import { assert, it } from "@effect/vitest"
import { SteerPart, TextPart, TurnDone, TurnEnded, TurnFailed, TurnStopped } from "@glass/contracts"
import { DateTime, Predicate } from "effect"
import type { PiEvent } from "./piRpc"
import {
  beginTurn,
  clearedSteers,
  Command,
  Input,
  step,
  stoppedReason,
  type TurnState,
} from "./piTurn"
import { permissionRequest } from "./toolCalls"
import type { StopEnding } from "./turnPhase"

const now = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const started = beginTurn("turn-1", { message: "Say hello", images: [], context: null }, now)

const retrying = beginTurn("turn-1", { message: "", images: [], context: null }, now, true)

const run = (
  inputs: ReadonlyArray<Input | PiEvent>,
  from: TurnState | null = started,
  stopping: StopEnding | null = null,
) => {
  let state = from
  const events = []
  const commands = []

  for (const input of inputs) {
    const next = step(state, "type" in input ? Input.Event({ event: input }) : input, now, stopping)
    state = next.state
    events.push(...next.events)
    commands.push(...next.commands)
  }

  return { state, events, commands }
}

const assistantEnd = (stopReason: string, errorMessage = ""): PiEvent => ({
  type: "message_end",
  message: { role: "assistant", stopReason, errorMessage },
})

it("releases a Turn that retries delivery after transport failure without claiming it ended", () => {
  for (const input of [Input.Refused({ turnId: "turn-1" }), Input.Exited({ lastError: null })]) {
    const lost = run([input], retrying)
    assert.isNull(lost.state)
    assert.deepStrictEqual(lost.events, [])
  }
})

it("keeps a completed provider failure terminal for a Turn that retries delivery", () => {
  const failed = run(
    [
      { type: "agent_start" },
      assistantEnd("error", "Invalid API key"),
      { type: "agent_settled" },
      Input.Idle({ idle: true, generation: 1 }),
    ],
    retrying,
  )

  assert.isNull(failed.state)
  const ended = failed.events.at(-1)
  assert.isTrue(
    Predicate.isTagged(ended, "TurnEnded") && Predicate.isTagged(ended.ended.ending, "Failed"),
  )
})

it("ends a Turn only when pi is idle after settling, ignoring a stale idle answer", () => {
  const settled = run([{ type: "agent_start" }, { type: "agent_settled" }])

  assert.deepStrictEqual(settled.commands, [Command.CheckIdle({ generation: 1 })])
  assert.isNotNull(settled.state)

  const restarted = run(
    [{ type: "agent_start" }, Input.Idle({ idle: true, generation: 1 })],
    settled.state,
  )

  assert.isNotNull(restarted.state)

  const done = run([Input.Idle({ idle: true, generation: 2 })], restarted.state)
  assert.isNull(done.state)
  assert.deepStrictEqual(
    done.events.at(-1),
    TurnEnded.make({ turnId: "turn-1", ended: { at: now, ending: TurnDone.make({}) } }),
  )
})

it("fails a Turn with the provider's own words for what went wrong", () => {
  const failed = run([
    { type: "agent_start" },
    assistantEnd("error", "overloaded"),
    { type: "agent_settled" },
    Input.Idle({ idle: true, generation: 1 }),
  ])

  assert.deepInclude(failed.events.at(-1), {
    ended: {
      at: now,
      ending: TurnFailed.make({ reason: "pi's model provider returned an error: overloaded" }),
    },
  })
})

it("streams text into one part and fails a tool call left running when pi exits", () => {
  const { events, state } = run([
    { type: "agent_start" },
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" },
    },
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" },
    },
    {
      type: "tool_execution_start",
      toolCallId: "call-1",
      toolName: "bash",
      args: { command: "sleep 10" },
    },
    Input.Exited({ lastError: "Error: out of memory" }),
  ])

  assert.isNull(state)
  assert.deepStrictEqual(
    events.map((event) => event._tag),
    ["PartSet", "PartAppended", "PartAppended", "PartSet", "PartSet", "TurnEnded"],
  )
  const failedCall = events[4]
  const part = Predicate.isTagged(failedCall, "PartSet") ? failedCall.part : undefined
  assert.deepInclude(failedCall, { index: 1 })
  assert.equal(Predicate.isTagged(part, "ToolCall") ? part.status : undefined, "failed")
  assert.deepInclude(events.at(-1), {
    ended: { at: now, ending: TurnFailed.make({ reason: stoppedReason("Error: out of memory") }) },
  })

  const text = run([
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" },
    },
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Hello" },
    },
  ])

  assert.deepStrictEqual(text.state?.turn.parts, [TextPart.make({ text: "Hello" })])
})

it("declines a dialog that arrives during a stop or between Turns", () => {
  const asked = Input.Asked({ part: permissionRequest("ask-1", "bash", { command: "ls" }) })

  for (const result of [run([asked], null), run([asked], started, TurnStopped.make({}))]) {
    assert.deepStrictEqual(result.commands, [Command.DeclineDialog({ id: "ask-1" })])
    assert.deepStrictEqual(result.events, [])
  }
})

it("withdraws unanswered dialogs when pi settles or refuses the Turn", () => {
  const asked = Input.Asked({ part: permissionRequest("ask", "write", { path: "notes.txt" }) })

  for (const end of [
    Input.Idle({ idle: true, generation: 0 }),
    Input.Refused({ turnId: "turn-1" }),
  ]) {
    const { state, commands } = run([asked, end])
    assert.isNull(state)
    assert.deepStrictEqual(commands, [Command.DeclineDialog({ id: "ask" })])
  }
})

it("expires a Permission request left waiting when pi exits", () => {
  const { events } = run([
    Input.Asked({ part: permissionRequest("ask-1", "bash", { command: "ls" }) }),
    Input.Exited({ lastError: null }),
  ])

  assert.deepStrictEqual(
    events.flatMap((event) =>
      Predicate.isTagged(event, "PartSet") && Predicate.isTagged(event.part, "PermissionRequest")
        ? [event.part.status]
        : [event._tag],
    ),
    ["waiting", "expired", "TurnEnded"],
  )
})

it("goes on with the Steers pi went idle holding, sending each prompt again and showing what the user wrote", () => {
  const steer = {
    message: "Use tabs",
    images: [],
    context: null,
    prompt: "Use tabs, as To-do 3 says",
    id: "steer-1",
  }

  const holding = { ...started, steers: [steer] }

  const idle = run(
    [
      { type: "message_start", message: { role: "user" } },
      { type: "agent_start" },
      { type: "agent_settled" },
      Input.Idle({ idle: true, generation: 1 }),
    ],
    holding,
  )

  assert.isNotNull(idle.state)
  assert.deepInclude(idle.commands, Command.Resume({ turnId: "turn-1", steers: [steer] }))

  const resumed = run(
    [{ type: "agent_start" }, { type: "message_start", message: { role: "user" } }],
    idle.state,
  )

  assert.deepStrictEqual(resumed.state?.turn.parts, [
    SteerPart.make({ message: "Use tabs", images: [], context: null }),
  ])
  assert.deepStrictEqual(resumed.state?.steers, [])

  const stopping = run(
    [Input.Idle({ idle: true, generation: 1 })],
    { ...holding, generation: 1 },
    TurnStopped.make({}),
  )

  assert.deepInclude(stopping.events.at(-1), { ended: { at: now, ending: TurnStopped.make({}) } })
  assert.deepInclude(
    stopping.events.flatMap((event) => (Predicate.isTagged(event, "PartSet") ? [event.part] : [])),
    SteerPart.make({ message: "Use tabs", images: [], context: null }),
  )
})

const tabs = { message: "/tabs", images: [], context: null, prompt: "/tabs", id: "steer-2" }

it("hands back the Steers pi cleared, and its follow-ups as its text", () => {
  const lint = { message: "Run lint", images: [], context: null, prompt: "Run lint", id: "steer-1" }

  assert.deepStrictEqual(
    clearedSteers([lint, tabs], {
      steering: ["Use tabs, not spaces"],
      followUp: ["Then run the tests"],
    }),
    {
      steers: ["steer-2"],
      others: [{ message: "Then run the tests", images: [], context: null }],
    },
  )
})

it("hands back an extension's own Steer, queued before the user's, as pi's text", () => {
  assert.deepStrictEqual(
    clearedSteers([tabs], {
      steering: ["From an extension", "Use tabs, not spaces"],
      followUp: [],
    }),
    {
      steers: ["steer-2"],
      others: [{ message: "From an extension", images: [], context: null }],
    },
  )
})

it("ends a Turn the user stopped as stopped when pi exits during the stop", () => {
  const { events } = run([Input.Exited({ lastError: null })], started, TurnStopped.make({}))

  assert.deepInclude(events.at(-1), { ended: { at: now, ending: TurnStopped.make({}) } })
})
