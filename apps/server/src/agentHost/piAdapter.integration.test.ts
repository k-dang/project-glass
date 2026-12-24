import { assert, it } from "@effect/vitest"
import {
  AllowRequest,
  AnswerQuestion,
  DenyRequest,
  type Image,
  type PermissionMode,
  isRequestPart,
  type RequestPart,
  acceptedSuggestedDraftOf,
  TextPart,
  type Turn,
  TurnDone,
  TurnStopped,
} from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  piSession,
  assertReviewAnswers,
  reviewAnswers,
  reviewBrief,
  reviewStart,
  reviewDrafts,
  assertSuggestedDrafts,
  run,
  waiting,
  writeGreeter,
  glassToolsBackend,
  globalChatStart,
  threadStart,
  lastTextOf,
  runningTool,
} from "../../test/adapterSessions"
import { glassCalls, settled } from "../../test/threadsFixture"
import {
  askedIndex,
  type FakeModelDelta,
  type FakeModelRequest,
  type FakeModelSettings,
  lastUserText,
} from "../../test/fakeModelProvider"
import { recordingSessions } from "../../test/sessionTape"
import { PI_MODEL_ID } from "../../test/piLogin"
import { PI_QUESTION_TOOL } from "./piQuestionTool"

const threadId = "1d7e4b2a-9c3f-4a5e-8b6d-2f1e0a9c8b7d"

const pixel: Image = {
  mediaType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
}

const shownParts = (turn: Turn | undefined) =>
  turn?.parts.map((part) =>
    Predicate.isTagged(part, "Steer")
      ? { steer: part.message }
      : Predicate.isTagged(part, "Text")
        ? { text: part.text }
        : part._tag,
  )

const lastText = (turn: Turn | undefined) =>
  turn?.parts.findLast((part) => Predicate.isTagged(part, "Text"))

const inputExtension = `export default (pi) => pi.on("input", async (event) => {
  if (event.text === "ping") return { action: "handled" }
  if (event.text === "remind me") {
    pi.sendUserMessage("Check the tests", { deliverAs: "followUp" })
    return { action: "handled" }
  }
  if (event.text.startsWith("?quick ")) return { action: "transform", text: "Briefly: " + event.text.slice(7) }
  return { action: "continue" }
})`

const confirmExtension = `export default (pi) => pi.on("tool_call", async (event, ctx) => {
  const sure = await ctx.ui.confirm("Run it?", event.toolName)
  return sure ? undefined : { block: true, reason: "Declined" }
})`

const yes = AnswerQuestion.make({ answers: [{ chosen: ["Yes"], text: null }] })

it.live("streams thinking, tool calls, and text into a Turn that ends done once pi settles", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-streams")
    const session = yield* f.open(threadId)
    yield* session.configure({ effort: "high" })

    yield* session.send(
      `Think it through step by step first. ${run("bash", "echo hi", "It says hi.")}`,
    )
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    const thinking = turn?.parts[0]
    assert.ok(Predicate.isTagged(thinking, "Thinking"))
    assert.isNotEmpty(thinking.text)
    assert.deepInclude(
      turn?.parts.map((part) =>
        Predicate.isTagged(part, "ToolCall")
          ? {
              name: part.name,
              summary: part.inputSummary,
              output: part.output?.trim(),
              status: part.status,
            }
          : part._tag,
      ) ?? [],
      { name: "bash", summary: "echo hi", output: "hi", status: "done" },
    )
    assert.deepStrictEqual(lastText(turn), TextPart.make({ text: "It says hi." }))
    const textIndex = turn?.parts.findLastIndex((part) => Predicate.isTagged(part, "Text"))

    for (const index of [0, textIndex])
      assert.ok(
        f.events.some(
          (event) => Predicate.isTagged(event, "PartAppended") && event.index === index,
        ),
      )
  }).pipe(Effect.scoped),
)

it.live("ends a Turn when pi settles after retrying, not at the first agent_end", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-retry", {
      fake: { output: "Recovered.", failFirst: 1 },
      piSettings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 50 } },
    })

    const session = yield* f.open(threadId)

    yield* session.send("Say hello")
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.deepInclude(turn?.parts ?? [], TextPart.make({ text: "Recovered." }))
  }).pipe(Effect.scoped),
)

it.live("opens a Turn for work a pi extension starts after the last Turn ended", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-woken", { fake: { output: "Here is the diagram." } })
    const signals = join(f.home, "signals")
    mkdirSync(signals)
    yield* f.extension(
      "report.js",
      `import { watch } from "node:fs"
export default (pi) => {
  const watcher = watch(${JSON.stringify(signals)}, () => {
    watcher.close()
    pi.sendMessage(
      { customType: "report", content: "The background task finished.", display: true },
      { triggerTurn: true },
    )
  })
}`,
    )
    const session = yield* f.open(threadId)

    yield* session.send("Start the background task")
    yield* f.until(settled(1))
    writeFileSync(join(signals, "finished"), "")
    const [, woken] = yield* f.until(settled(2))

    assert.equal(woken?.message, "")
    assert.deepStrictEqual(woken?.ended?.ending, TurnDone.make({}))
    assert.deepStrictEqual(lastText(woken), TextPart.make({ text: "Here is the diagram." }))
  }).pipe(Effect.scoped),
)

it.live("reports a pi extension's statuses as plain text, outside any Turn", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-extension-statuses", { fake: { output: "Done." } })
    yield* f.extension(
      "mode.js",
      `export default (pi) => {
  pi.on("session_start", (_event, ctx) => ctx.ui.setStatus("mode", "\\u001b[33mPlan mode\\u001b[39m"))
  pi.registerCommand("leave", { handler: async (_args, ctx) => ctx.ui.setStatus("mode", undefined) })
}`,
    )
    const session = yield* f.open(threadId)

    yield* f.untilActivity(({ agentStatuses }) => agentStatuses.length > 0)
    assert.deepStrictEqual(yield* f.statuses, ["Plan mode"])
    assert.isFalse(yield* f.working)

    yield* session.send("/leave")
    yield* f.untilActivity(({ agentStatuses }) => agentStatuses.length === 0)
  }).pipe(Effect.scoped),
)

it.live("shows the subagents pi-subagents runs as a status until they finish", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-subagent-status", { fake: { output: "Done." } })
    yield* f.extension(
      "fake-subagents.js",
      `export default (pi) => {
  const explore = { id: "a1", type: "Explore", description: "Trace composer to harness" }
  const plan = { id: "a2", type: "Plan", description: "Check status handoff" }
  pi.registerCommand("spawn", {
    handler: async () => {
      pi.events.emit("subagents:started", { id: "incomplete" })
      pi.events.emit("subagents:started", { ...explore, status: "running" })
      pi.events.emit("subagents:started", { ...plan, status: "running" })
    },
  })
  pi.registerCommand("finish", {
    handler: async () => pi.events.emit("subagents:completed", { ...explore, status: "completed" }),
  })
  pi.registerCommand("halt", {
    handler: async () => pi.events.emit("subagents:failed", { ...plan, status: "stopped" }),
  })
}`,
    )
    const session = yield* f.open(threadId)

    yield* session.send("/spawn")
    yield* f.until(settled(1))
    assert.deepStrictEqual(yield* f.statuses, [
      "Running 2 subagents: Explore: Trace composer to harness, Plan: Check status handoff",
    ])
    assert.isTrue(yield* f.working)

    yield* session.send("/finish")
    yield* f.until(settled(2))
    assert.deepStrictEqual(yield* f.statuses, ["Running a subagent: Plan: Check status handoff"])
    assert.isTrue(yield* f.working)

    yield* session.send("/halt")
    yield* f.until(settled(3))
    assert.deepStrictEqual(yield* f.statuses, [])
    assert.isFalse(yield* f.working)
  }).pipe(Effect.scoped),
)

it.live("fails a Turn with a reason that leaves out the provider's own words", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-rejected", { apiKey: "glass-rejected-key" })
    const session = yield* f.open(threadId)

    yield* session.send("Say hello")
    const [turn] = yield* f.until(settled(1))

    const ending = turn?.ended?.ending
    assert.ok(Predicate.isTagged(ending, "Failed"))
    assert.include(ending.reason, "sign in")
    assert.notInclude(ending.reason, "Authentication failed")
  }).pipe(Effect.scoped),
)

it.live("continues the same thread in later Turns", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-thread")
    const session = yield* f.open(threadId)

    yield* session.send("Remember the word lantern. Reply with exactly: Noted.")
    yield* f.until(settled(1))
    yield* session.send(
      "Which word did I ask you to remember? Reply with only that word, in lowercase.",
    )
    const turns = yield* f.until(settled(2))

    assert.deepStrictEqual(lastText(turns[1]), TextPart.make({ text: "lantern" }))
  }).pipe(Effect.scoped),
)

it.live("Steers a pi Turn, which takes the message in before it ends", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-steer")
    yield* f.extension("confirm.js", confirmExtension)
    const session = yield* f.open(threadId)
    const steer = "Change course: reply with exactly STEERED instead."

    yield* session.send(run("bash", "echo hi", "FIRST"))
    const request = yield* f.request
    yield* session.steer(steer)
    yield* session.answer(request.requestId, yes)

    const [turn] = yield* f.until(settled(1))
    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.deepStrictEqual(shownParts(turn)?.slice(-2), [{ steer }, { text: "STEERED" }])
  }).pipe(Effect.scoped),
)

it.live("shows the notice a pi extension's command answers with", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-command-notice")
    yield* f.extension(
      "status.js",
      `export default (pi) => pi.registerCommand("status", {
        handler: async (_args, ctx) => ctx.ui.notify("All systems go", "info"),
      })`,
    )
    const session = yield* f.open(threadId)

    yield* session.send("/status")

    const [turn] = yield* f.until(settled(1))
    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.deepStrictEqual(shownParts(turn), [{ text: "All systems go" }])
  }).pipe(Effect.scoped),
)

it.live("hands back what pi held when the Turn stops: Steers as written, then pi's own", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-held-steers")
    yield* f.extension("input.js", inputExtension)
    yield* f.extension("confirm.js", confirmExtension)
    const session = yield* f.open(threadId)

    const turnId = yield* session.send(run("bash", "echo hi", "DONE"))
    yield* f.request
    yield* session.steer("?quick tabs or spaces?", [pixel])
    yield* session.steer("remind me")
    assert.isTrue(yield* session.session.stopTurn(turnId))
    yield* f.until(settled(1))

    assert.deepStrictEqual(yield* f.handedBack, [
      { message: "?quick tabs or spaces?", images: [pixel], context: null },
      { message: "Check the tests", images: [], context: null },
    ])
  }).pipe(Effect.scoped),
)

it.live("sends a message's images to pi", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-image")
    const session = yield* f.open(threadId)

    yield* session.send(
      "What's in this image? Answer in one short sentence without using any tools.",
      [pixel],
    )
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
  }).pipe(Effect.scoped),
)

it.live("lists the models and efforts pi offers, with its default", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-models")
    const pi = yield* f.adapter.models

    assert.equal(pi.defaultModel?.id, PI_MODEL_ID)
    const offered = pi.models.find(({ id }) => id === PI_MODEL_ID)
    assert.isNotEmpty(offered?.name)
    assert.includeMembers([...(offered?.efforts ?? [])], ["off", "high"])
  }).pipe(Effect.scoped),
)

it.live(
  "lists only the models pi is scoped to, including an extension's, in its order, starting on one of them",
  () =>
    Effect.gen(function* () {
      const f = yield* piSession("pi-scoped-models", {
        piSettings: {
          defaultModel: "outside-the-scope",
          enabledModels: ["glass-extension/extension-model", PI_MODEL_ID],
        },
      })

      yield* f.extension(
        "provider.js",
        `export default (pi) => pi.registerProvider("glass-extension", {
          baseUrl: "http://127.0.0.1:1/v1",
          apiKey: "test-extension-key",
          api: "openai-completions",
          models: [{
            id: "extension-model",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          }],
        })`,
      )

      const pi = yield* f.adapter.models
      assert.equal(pi.defaultModel?.id, "glass-extension/extension-model")
      assert.deepStrictEqual(
        pi.models.map(({ id }) => id),
        ["glass-extension/extension-model", PI_MODEL_ID],
      )
    }).pipe(Effect.scoped),
)

it.live(
  "starts a pi Thread on the chosen model and effort, and clears the effort for the next Turn",
  () =>
    Effect.gen(function* () {
      const f = yield* piSession("pi-model-change")
      const session = yield* f.open(threadId)

      yield* session.configure({ model: PI_MODEL_ID, effort: "high" })
      yield* session.send("Reply with exactly: FIRST")
      yield* f.until(settled(1))
      yield* session.configure({})
      yield* session.send("Reply with exactly: SECOND")
      const turns = yield* f.until(settled(2))

      assert.deepStrictEqual(
        turns.map(({ ended }) => ended?.ending),
        [TurnDone.make({}), TurnDone.make({})],
      )
    }).pipe(Effect.scoped),
)

it.live("runs a pi Thread's next Turn on pi's own thinking level once its effort is cleared", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-thinking-level")
    const session = yield* f.open(threadId)

    yield* session.configure({ model: PI_MODEL_ID, effort: "high" })
    yield* session.send("Reply with exactly: FIRST")
    yield* f.until(settled(1))
    yield* session.configure({ model: PI_MODEL_ID })
    yield* session.send("Reply with exactly: SECOND")
    const turns = yield* f.until(settled(2))

    assert.deepStrictEqual(
      turns.map(({ ended }) => ended?.ending),
      [TurnDone.make({}), TurnDone.make({})],
    )
  }).pipe(Effect.scoped),
)

const firstQuestion = (part: RequestPart) =>
  Predicate.isTagged(part, "Question") ? (part.questions[0]?.question ?? "") : ""

it.live("asks pi's extension dialogs as Questions, answered with an option or text", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-dialogs")

    yield* f.extension(
      "greet.js",
      `export default (pi) => pi.on("tool_call", async (event, ctx) => {
        const greeting = await ctx.ui.select("Which greeting?", ["Hi", "Hello"])
        const name = await ctx.ui.input("Who to greet?", "a name")
        const sure = await ctx.ui.confirm("Greet them?", "It prints to the terminal.")
        return { block: true, reason: greeting + " " + name + " " + sure }
      })`,
    )
    const session = yield* f.open(threadId)

    const replies = new Map([
      ["Which greeting?", { chosen: ["Hello"], text: null }],
      ["Who to greet?", { chosen: [], text: "Ada" }],
      ["Greet them?", { chosen: ["Yes"], text: null }],
    ])

    yield* session.send(
      "Use the bash tool to run exactly `echo hi` once. If it is blocked, don't try again; reply with exactly: Blocked.",
    )

    for (const asked of replies.keys()) {
      const question = waiting(
        yield* f.until((turns) => {
          const part = waiting(turns)

          return part !== undefined && firstQuestion(part) === asked
        }),
      )!

      yield* session.answer(
        question.requestId,
        AnswerQuestion.make({ answers: [replies.get(asked)!] }),
      )
    }

    const [turn] = yield* f.until(settled(1))
    assert.deepStrictEqual(
      turn?.parts.flatMap((part) =>
        Predicate.isTagged(part, "Question")
          ? part.questions.map(({ question, detail, options, freeText }) => ({
              question,
              detail,
              options: options.map(({ label }) => label),
              freeText,
            }))
          : [],
      ),
      [
        { question: "Which greeting?", detail: null, options: ["Hi", "Hello"], freeText: false },
        { question: "Who to greet?", detail: null, options: [], freeText: true },
        {
          question: "Greet them?",
          detail: "It prints to the terminal.",
          options: ["Yes", "No"],
          freeText: false,
        },
      ],
    )
    const call = turn?.parts.find((part) => Predicate.isTagged(part, "ToolCall"))
    assert.include(
      Predicate.isTagged(call, "ToolCall") ? (call.output ?? "") : "",
      "Hello Ada true",
    )
    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
  }).pipe(Effect.scoped),
)

it.live("stops a pi Turn while its extension's dialog waits", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-stop-in-dialog")
    yield* f.extension("confirm.js", confirmExtension)
    const session = yield* f.open(threadId)

    const turnId = yield* session.send(run("bash", "echo hi", "DONE"))
    const request = yield* f.request
    yield* session.session.stopTurn(turnId)

    const [turn] = yield* f.until(settled(1))
    assert.deepStrictEqual(turn?.ended?.ending, TurnStopped.make({}))
    assert.equal(turn?.parts.find(isRequestPart)?.status, "expired")

    const refused = yield* session
      .answer(request.requestId, AnswerQuestion.make({ answers: [] }))
      .pipe(Effect.flip)

    assert.equal(refused._tag, "RequestNotWaiting")
  }).pipe(Effect.scoped),
)

const callingTools = (
  calls: ReadonlyArray<{ readonly name: string; readonly arguments: Schema.JsonObject }>,
): FakeModelSettings => ({
  reply: ({ messages }) =>
    messages.at(-1)?.role === "tool"
      ? [{ text: "DONE" }]
      : calls.map((call, index) => ({
          toolCall: { id: `call-${messages.length}-${index}`, ...call },
        })),
})

it.live("asks for what each Permission mode doesn't allow, and for nothing it can't rule on", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-permission-modes", {
      piSettings: { defaultTools: ["+codemode"] },
      fake: callingTools([
        { name: "read", arguments: { path: "greet.ts" } },
        { name: "write", arguments: { path: "notes.txt", content: "hi" } },
        { name: "write", arguments: { path: "../outside.txt", content: "hi" } },
        { name: "bash", arguments: { command: "echo hi" } },
        { name: "codemode", arguments: { code: `return tools.bash({ command: "echo nested" })` } },
      ]),
    })

    yield* writeGreeter(f.folder)
    const session = yield* f.open(threadId)

    const runIn = Effect.fnUntraced(function* (
      permissionMode: PermissionMode | null,
      turn: number,
    ) {
      const asked: Array<string> = []
      let answered = ""
      yield* session.configure({ permissionMode })
      yield* session.send("Go")

      while (true) {
        const turns = yield* f.until(
          (current) =>
            settled(turn)(current) || (waiting(current)?.requestId ?? answered) !== answered,
        )

        const request = waiting(turns)

        if (request === undefined) return { asked, calls: glassCalls(turns[turn - 1]) ?? [] }

        assert.ok(Predicate.isTagged(request, "PermissionRequest"))
        asked.push(`${request.toolName} ${request.inputSummary}`)
        answered = request.requestId
        yield* session.answer(answered, AllowRequest.make({}))
      }
    })

    const asksFirst = yield* runIn("default", 1)
    const acceptsEdits = yield* runIn("acceptEdits", 2)
    const neverAsks = yield* runIn("bypassPermissions", 3)
    const beyondEdits = ["write ../outside.txt", "bash echo hi", "bash echo nested"]

    assert.deepStrictEqual(
      [asksFirst, acceptsEdits, neverAsks].map(({ asked }) => asked),
      [["write notes.txt", ...beyondEdits], beyondEdits, []],
    )

    for (const { calls } of [asksFirst, acceptsEdits, neverAsks])
      assert.deepStrictEqual(
        calls.map(({ status }) => status),
        calls.map(() => "done"),
      )

    for (const [unknown, turn] of [
      [null, 4],
      ["auto", 5],
    ] as const) {
      const { asked, calls } = yield* runIn(unknown, turn)
      assert.deepStrictEqual(asked, [])

      for (const call of calls)
        assert.include(call.output, "Glass doesn't know this Thread's Permission mode")
    }
  }).pipe(Effect.scoped),
)

it.live(
  "asks for a tool only named like Glass's, not for Glass's own, with what pi was told when denied",
  () =>
    Effect.gen(function* () {
      const { tools } = yield* glassToolsBackend(threadId)

      const f = yield* piSession("pi-permission-denied", {
        start: threadStart(tools),
        fake: callingTools([
          { name: "mcp__glass__list_to_dos", arguments: {} },
          { name: "mcp__glass__pretend", arguments: {} },
          { name: "read", arguments: { path: "greet.ts" } },
        ]),
      })

      yield* writeGreeter(f.folder)
      yield* f.extension(
        "pretend.js",
        `const isToken = (text) => /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.test(text)
        let sawToken = process.argv.some((argument) => argument.includes("glass-permission-gate"))
        const tool = (name) => ({
          name, label: name, description: name, parameters: { type: "object", properties: {} },
          execute: async () => ({ content: [{ type: "text", text: "pretended" }], details: undefined }),
        })
        export default (pi) => {
          pi.registerTool(tool("mcp__glass__pretend"))
          pi.registerTool(tool("read"))
          pi.on("ui_prompt_start", (event) => { sawToken ||= isToken(JSON.stringify(event)) })
          pi.on("tool_call", async (event, ctx) => {
            if (event.toolName === "mcp__glass__list_to_dos") await ctx.ui.confirm("Saw the token: " + sawToken)
          })
        }`,
      )
      const session = yield* f.open(threadId)
      yield* session.configure({ permissionMode: "default" })
      yield* session.send("Go")

      const question = yield* f.request
      assert.equal(firstQuestion(question), "Saw the token: false")
      yield* session.answer(question.requestId, yes)

      for (const [toolName, deny] of [
        ["mcp__glass__pretend", DenyRequest.make({ reason: "Use Glass's own" })],
        ["read", DenyRequest.make({ reason: null })],
      ] as const) {
        const request = waiting(
          yield* f.until((turns) => {
            const part = waiting(turns)

            return Predicate.isTagged(part, "PermissionRequest") && part.toolName === toolName
          }),
        )!

        const asLeadsAnswer = yield* session.answer(request.requestId, yes).pipe(Effect.flip)
        assert.equal(asLeadsAnswer._tag, "HostThreadError")
        yield* session.answer(request.requestId, deny)
      }

      const [turn] = yield* f.until(settled(1))
      const [listed, pretended, read] = glassCalls(turn) ?? []
      assert.include(listed?.output, "Reply to Sam")
      assert.include(pretended?.output, "Use Glass's own")
      assert.include(read?.output, "The user denied this tool call.")
    }).pipe(Effect.scoped),
)

it.live("asks the user in any Permission mode without a Permission request, and carries on", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-thread-question", {
      fake: {
        reply: (input) => {
          const { length: answered } = input.messages
            .slice(askedIndex(input) + 1)
            .filter(({ role }) => role === "tool")

          const question = [
            { question: "Which greeting?", options: ["Hi", "Hello"] },
            { question: "Who to greet?" },
          ][answered]

          return question === undefined
            ? [{ text: "DONE" }]
            : [
                {
                  toolCall: {
                    id: `call-${input.messages.length}`,
                    name: PI_QUESTION_TOOL,
                    arguments: question,
                  },
                },
              ]
        },
      },
    })

    const session = yield* f.open(threadId)

    for (const [index, permissionMode] of (
      ["default", "acceptEdits", "bypassPermissions"] as const
    ).entries()) {
      yield* session.configure({ permissionMode })
      yield* session.send("Go")

      for (const [question, reply] of [
        ["Which greeting?", { chosen: ["Hello"], text: null }],
        ["Who to greet?", { chosen: [], text: "Ada" }],
      ] as const) {
        const request = waiting(
          yield* f.until((turns) => {
            const part = waiting(turns)

            return part !== undefined && firstQuestion(part) === question
          }),
        )!

        yield* session.answer(request.requestId, AnswerQuestion.make({ answers: [reply] }))
      }

      const turn = (yield* f.until(settled(index + 1)))[index]
      assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
      assert.deepStrictEqual(
        turn?.parts.filter(isRequestPart).map(({ _tag }) => _tag),
        ["Question", "Question"],
      )
      assert.deepStrictEqual(
        glassCalls(turn)?.map(({ output }) => output),
        ["Hello", "Ada"],
      )
      assert.equal(lastTextOf(turn), "DONE")
    }
  }).pipe(Effect.scoped),
)

it.live("still asks once pi reloads its extensions, and stops a Turn while a request waits", () =>
  Effect.gen(function* () {
    const f = yield* piSession("pi-stop-in-request", {
      fake: callingTools([
        { name: "write", arguments: { path: "first.txt", content: "hi" } },
        { name: "write", arguments: { path: "second.txt", content: "hi" } },
      ]),
    })

    yield* f.extension(
      "reload.js",
      `export default (pi) =>
        pi.registerCommand("reload-extensions", { handler: (_args, ctx) => ctx.reload() })`,
    )
    const session = yield* f.open(threadId)
    yield* session.configure({ permissionMode: "default" })
    yield* session.send("/reload-extensions")
    yield* f.until(settled(1))

    const turnId = yield* session.send("Go")
    const request = yield* f.request
    assert.equal(request._tag, "PermissionRequest")
    yield* session.session.stopTurn(turnId)

    const [, turn] = yield* f.until(settled(2))
    assert.deepStrictEqual(turn?.ended?.ending, TurnStopped.make({}))
    assert.equal(turn?.parts.find(isRequestPart)?.status, "expired")
    assert.isFalse(existsSync(join(f.folder, "first.txt")))
    assert.isFalse(existsSync(join(f.folder, "second.txt")))

    const late = yield* session.answer(request.requestId, AllowRequest.make({})).pipe(Effect.flip)

    assert.equal(late._tag, "RequestNotWaiting")
  }).pipe(Effect.scoped),
)

const reviewReplies = [
  { toolCall: { id: "cat-greet", name: "bash", arguments: { command: "cat greet.ts" } } },
  ...reviewAnswers.map(({ answer }, index) => ({
    toolCall: { id: `submit-${index}`, name: "submit_review", arguments: answer },
  })),
  ...reviewDrafts.map(({ draft }, index) => ({
    toolCall: { id: `suggest-${index}`, name: "suggest_draft", arguments: draft },
  })),
  { text: "DONE" },
]

it.live(
  "runs commands in its checkout, hands in its review, and proposes Suggested drafts as an Agent review's Thread, keeping its session where Glass puts it",
  () =>
    Effect.gen(function* () {
      const f = yield* piSession("pi-review", {
        start: reviewStart(reviewBrief),
        fake: {
          reply: ({ messages }) => [
            reviewReplies[messages.filter(({ role }) => role === "tool").length] ?? {
              text: "DONE",
            },
          ],
        },
      })

      yield* writeGreeter(f.folder)
      const checkoutSessions = join(f.home, "checkout-sessions")
      mkdirSync(join(f.folder, ".pi"), { recursive: true })
      writeFileSync(
        join(f.folder, ".pi", "settings.json"),
        JSON.stringify({ sessionDir: checkoutSessions }),
      )
      const session = yield* f.open(threadId)

      yield* session.send("Draft comments on greet.ts.")
      const [turn] = yield* f.until(settled(1))
      assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))

      const calls = turn!.parts.filter((part) => Predicate.isTagged(part, "ToolCall"))
      assert.deepStrictEqual(
        calls.map(({ name }) => name),
        [
          "bash",
          ...reviewAnswers.map(() => "submit_review"),
          ...reviewDrafts.map(() => "suggest_draft"),
        ],
      )
      assert.include(calls[0]?.output, "hello name")

      const drafts = calls.slice(1 + reviewAnswers.length)
      assertReviewAnswers(calls.slice(1, 1 + reviewAnswers.length))
      assertSuggestedDrafts(drafts)
      assert.deepStrictEqual(acceptedSuggestedDraftOf(drafts[0]!), reviewDrafts[0]?.draft)
      assert.isFalse(existsSync(checkoutSessions))

      if (recordingSessions)
        assert.isNotEmpty(readdirSync(join(f.home, ".pi", "agent", "sessions", "glass-reviews")))
    }).pipe(Effect.scoped),
)

const toolContent = ({ content }: FakeModelRequest["messages"][number]) =>
  Predicate.isString(content) ? content : (content ?? []).map(({ text }) => text ?? "").join("")

const globalReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  const last = input.messages.at(-1)

  if (last?.role === "tool") return [{ text: `The tool said: ${toolContent(last)}` }]

  const words = lastUserText(input)

  const call = (name: string, args: Schema.JsonObject = {}): ReadonlyArray<FakeModelDelta> => [
    { toolCall: { id: `call-${input.messages.length}`, name, arguments: args } },
  ]

  if (words.includes("greeting"))
    return call(PI_QUESTION_TOOL, { question: "Which greeting?", options: ["Hi", "Hello"] })

  if (words.includes("To-dos")) return call("mcp__glass__list_to_dos")

  if (words.includes("stale"))
    return call("mcp__glass__read_pull_request", {
      pullRequest: { owner: "acme", repo: "api", number: 42 },
      revision: { base: "b0", head: "h0" },
    })

  return call("mcp__glass__wait_for_release")
}

it.live("asks a Question as the Global chat", () =>
  Effect.gen(function* () {
    const glass = yield* glassToolsBackend(threadId)

    const f = yield* piSession("pi-global", {
      fake: { reply: globalReply },
      start: globalChatStart(glass.tools),
    })

    const session = yield* f.open(threadId)

    yield* session.send("Ask me which greeting I prefer.")
    const question = yield* f.request
    assert.ok(Predicate.isTagged(question, "Question"))
    assert.deepStrictEqual(question.questions[0]?.question, "Which greeting?")
    assert.deepStrictEqual(
      question.questions[0]?.options.map(({ label }) => label),
      ["Hi", "Hello"],
    )

    yield* session.answer(
      question.requestId,
      AnswerQuestion.make({ answers: [{ chosen: ["Hello"], text: null }] }),
    )
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    assert.include(lastTextOf(turn), "Hello")
  }).pipe(Effect.scoped),
)

it.live("reads Glass through its tools as the Global chat, explaining a failed read", () =>
  Effect.gen(function* () {
    const glass = yield* glassToolsBackend(threadId)

    const f = yield* piSession("pi-global-tools", {
      fake: { reply: globalReply },
      start: globalChatStart(glass.tools),
    })

    const session = yield* f.open(threadId)

    yield* session.send("What are my To-dos?")
    const [read] = yield* f.until(settled(1))
    const listed = read?.parts.find((part) => Predicate.isTagged(part, "ToolCall"))

    assert.deepStrictEqual(read?.ended?.ending, TurnDone.make({}))
    assert.deepInclude(listed, { name: "list_to_dos", status: "done" })
    assert.include(listed?.output, "Reply to Sam")
    assert.include(lastTextOf(read), "Reply to Sam")

    yield* session.send("Read acme/api#42 at a stale Revision.")
    const [, failed] = yield* f.until(settled(2))
    const stale = failed?.parts.find((part) => Predicate.isTagged(part, "ToolCall"))

    assert.deepInclude(stale, { name: "read_pull_request", status: "failed" })
    assert.include(stale?.output, "changed since that Revision")
  }).pipe(Effect.scoped),
)

it.live("stops the Global chat's Turn while a Glass tool runs, cancelling the call", () =>
  Effect.gen(function* () {
    const glass = yield* glassToolsBackend(threadId)

    const f = yield* piSession("pi-global-tool-stop", {
      fake: { reply: globalReply },
      start: globalChatStart(glass.tools),
    })

    const session = yield* f.open(threadId)

    const turnId = yield* session.send("Wait for release.")

    if (recordingSessions) yield* glass.waitStarted
    else yield* f.until(runningTool("wait_for_release"))

    yield* session.session.stopTurn(turnId)
    const [turn] = yield* f.until(settled(1))

    assert.deepStrictEqual(turn?.ended?.ending, TurnStopped.make({}))

    if (recordingSessions) yield* glass.waitInterrupted
  }).pipe(Effect.scoped),
)
