import { assert, it } from "@effect/vitest"
import {
  AllowRequest,
  type AgentEvent,
  SteerPart,
  TextPart,
  ThinkingPart,
  TurnDone,
  TurnFailed,
  TurnStopped,
} from "@glass/contracts"
import { DateTime, Predicate } from "effect"
import { permissionRequest } from "../toolCalls"
import type { Steer, StopEnding } from "../turnPhase"
import { beginTurn, Command, Input, step, type TurnState } from "./codexTurn"
import type { Notification, ThreadItem } from "./protocol"

const now = DateTime.makeUnsafe("2026-12-12T12:00:00Z")

const begun = beginTurn("turn-1", { message: "Say hello", images: [], context: null }, now)

const inThread = { threadId: "thread" }

const turnStarted: Notification = {
  method: "turn/started",
  params: { threadId: "thread", turn: { id: "codex-turn", status: "inProgress", error: null } },
}

const turnCompleted = (
  status: "completed" | "interrupted" | "failed",
  error: string | null = null,
  id = "codex-turn",
): Notification => ({
  method: "turn/completed",
  params: {
    threadId: "thread",
    turn: { id, status, error: error === null ? null : { message: error } },
  },
})

const started = (item: ThreadItem): Notification => ({
  method: "item/started",
  params: { ...inThread, item },
})

const completed = (item: ThreadItem): Notification => ({
  method: "item/completed",
  params: { ...inThread, item },
})

const run = (
  inputs: ReadonlyArray<Input | Notification>,
  from: TurnState | null = begun,
  stopping: StopEnding | null = null,
) => {
  let state = from
  const events: Array<AgentEvent> = []
  const commands: Array<Command> = []

  for (const input of inputs) {
    const next = step(
      state,
      "method" in input ? Input.Notified({ notification: input }) : input,
      now,
      stopping,
    )

    state = next.state
    events.push(...next.events)
    commands.push(...next.commands)
  }

  return { state, events, commands }
}

const ending = (events: ReadonlyArray<AgentEvent>) =>
  events.findLast((event) => Predicate.isTagged(event, "TurnEnded"))?.ended.ending

it("says which files a Codex patch created, apart from those it edited", () => {
  const patch = {
    type: "fileChange" as const,
    id: "patch-1",
    status: "completed",
    changes: [
      { path: "/work/plan.md", kind: { type: "add" }, diff: "# Plan" },
      { path: "/work/README.md", kind: { type: "update" }, diff: "+See plan.md" },
    ],
  }

  const { events } = run([turnStarted, started(patch), completed(patch)])

  const calls = events.flatMap((event) =>
    Predicate.isTagged(event, "PartSet") && Predicate.isTagged(event.part, "ToolCall")
      ? [event.part]
      : [],
  )

  assert.equal(calls.at(-1)?.status, "done")
  assert.deepStrictEqual(JSON.parse(calls.at(-1)?.input ?? ""), {
    path: "/work/plan.md, /work/README.md",
    added: ["/work/plan.md"],
  })
})

it("streams Codex's reasoning, replies and commands into parts, ending done when its turn completes", () => {
  const command = {
    type: "commandExecution" as const,
    id: "cmd",
    command: "echo hi",
    cwd: "/work",
    status: "inProgress",
    aggregatedOutput: null,
  }

  const streamed = run([
    turnStarted,
    {
      method: "item/reasoning/summaryTextDelta",
      params: { ...inThread, itemId: "r", delta: "Plan" },
    },
    completed({ type: "reasoning", id: "r", summary: ["Plan", "Act"], content: [] }),
    started(command),
    completed({ ...command, status: "completed", aggregatedOutput: "hi\n" }),
    started({ type: "agentMessage", id: "m", text: "" }),
    { method: "item/agentMessage/delta", params: { ...inThread, itemId: "m", delta: "It says" } },
    completed({ type: "agentMessage", id: "m", text: "It says hi." }),
  ])

  const parts = streamed.state?.turn.parts ?? []

  assert.deepStrictEqual(
    parts.map((part) => (Predicate.isTagged(part, "ToolCall") ? part.output : part)),
    [ThinkingPart.make({ text: "Plan\n\nAct" }), "hi\n", TextPart.make({ text: "It says hi." })],
  )
  assert.deepInclude(parts[1], { name: "shell", inputSummary: "echo hi", status: "done" })
  const done = run([turnCompleted("completed")], streamed.state)
  assert.isNull(done.state)
  assert.deepStrictEqual(ending(done.events), TurnDone.make({}))
})

it("marks a Glass tool call by its own name, failed when Codex reports its error", () => {
  const call = {
    type: "mcpToolCall" as const,
    id: "mcp",
    server: "glass_tools",
    tool: "list_to_dos",
    status: "inProgress",
    arguments: {},
    result: null,
    error: null,
  }

  const { state } = run([
    turnStarted,
    started(call),
    completed({ ...call, status: "failed", error: { message: "Glass isn't connected" } }),
  ])

  assert.deepInclude(state?.turn.parts[0], {
    name: "list_to_dos",
    output: "Glass isn't connected",
    status: "failed",
  })
})

it("shows a Steer where Codex takes it in, and any it never reported when the turn ends", () => {
  const taken: Steer = { id: "steer-1", message: "Use tabs", images: [], context: null, prompt: "" }
  const late: Steer = { ...taken, id: "steer-2", message: "Also spaces" }
  const steering = { ...begun, steers: [taken, late] }

  const { state } = run(
    [turnStarted, started({ type: "userMessage", id: "u", clientId: "steer-1" })],
    steering,
  )

  assert.deepStrictEqual(state?.turn.parts, [
    SteerPart.make({ message: "Use tabs", images: [], context: null }),
  ])
  assert.deepStrictEqual(state?.steers, [late])

  const ended = run([turnCompleted("completed")], state)
  assert.deepStrictEqual(
    ended.events.flatMap((event) =>
      Predicate.isTagged(event, "PartSet") && Predicate.isTagged(event.part, "Steer")
        ? [event.part.message]
        : [],
    ),
    ["Also spaces"],
  )
})

it("fails a Turn with Codex's error, asking the user to sign in when that is the error", () => {
  const failed = run([turnStarted, turnCompleted("failed", "stream disconnected")])
  assert.deepStrictEqual(
    ending(failed.events),
    TurnFailed.make({ reason: "Codex stopped with an error: stream disconnected" }),
  )

  const signedOut = run([
    turnStarted,
    {
      method: "error",
      params: { ...inThread, error: { message: "401 Unauthorized" }, willRetry: false },
    },
    turnCompleted("failed"),
  ])

  const reason = ending(signedOut.events)
  assert.ok(Predicate.isTagged(reason, "Failed"))
  assert.include(reason.reason, "codex login")
})

it("stops a Turn whose request waits, expiring the request and withdrawing it from Codex", () => {
  const asked = permissionRequest("request-1", "shell", { command: "touch notes.txt" })
  const waiting = run([turnStarted, Input.Asked({ part: asked })]).state

  const stopped = run([turnCompleted("interrupted")], waiting, TurnStopped.make({}))

  assert.isNull(stopped.state)
  assert.deepStrictEqual(ending(stopped.events), TurnStopped.make({}))
  assert.deepInclude(
    stopped.events.find((event) => Predicate.isTagged(event, "PartSet")),
    { part: { ...asked, status: "expired" } },
  )
  assert.deepStrictEqual(stopped.commands, [Command.Withdraw({ requestIds: ["request-1"] })])
})

it("settles an answered request in place", () => {
  const asked = permissionRequest("request-1", "shell", { command: "ls" })

  const { state } = run([
    turnStarted,
    Input.Asked({ part: asked }),
    Input.Answered({ requestId: "request-1", answer: AllowRequest.make({}) }),
  ])

  assert.deepStrictEqual(state?.turn.parts, [{ ...asked, status: "allowed" }])
})

it("withdraws a request that arrives during a stop or between Turns", () => {
  const asked = permissionRequest("request-1", "shell", { command: "ls" })

  const waiting = run([turnStarted]).state
  const stopping = run([Input.Asked({ part: asked })], waiting, TurnStopped.make({}))
  assert.deepStrictEqual(stopping, {
    state: waiting,
    events: [],
    commands: [Command.Withdraw({ requestIds: ["request-1"] })],
  })
  assert.deepStrictEqual(run([Input.Asked({ part: asked })], null), {
    state: null,
    events: [],
    commands: [Command.Withdraw({ requestIds: ["request-1"] })],
  })
})

it("ignores another Codex turn completing, and fails the Turn when Codex exits", () => {
  const { state, events } = run([turnStarted, turnCompleted("completed", null, "other-turn")])
  assert.isNotNull(state)
  assert.isFalse(events.some((event) => Predicate.isTagged(event, "TurnEnded")))

  const exited = run([Input.Exited()], state)
  assert.isNull(exited.state)
  assert.ok(Predicate.isTagged(ending(exited.events), "Failed"))
})
