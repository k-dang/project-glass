import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { TurnDone, type TurnEnding } from "@glass/contracts"
import { Effect, Predicate, Queue } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { glassToolsBackend } from "../../test/adapterSessions"
import { bundledPi } from "../../test/demoThread"
import { type FakeModelSettings, fakeModelProvider, textOf } from "../../test/fakeModelProvider"
import { isolatedHome, stubHome } from "../../test/harness"
import { piAdapter } from "./piAdapter"
import { PI_QUESTION_TOOL } from "./piQuestionTool"
import { errorIn } from "./piRpc"

const registers = (tool: string) => `export default (pi) => pi.registerTool({
  name: ${JSON.stringify(tool)},
  label: "Ask",
  description: "Ask the user",
  parameters: { type: "object", properties: {} },
  execute: async () => ({ content: [], details: undefined }),
})`

const startWithUserExtension = Effect.fnUntraced(function* (
  source: string,
  fake: FakeModelSettings = { output: "ok" },
) {
  const home = yield* isolatedHome
  stubHome(home)
  vi.stubEnv("PI_OFFLINE", "1")
  const folder = join(home, "work")
  mkdirSync(folder)
  const extension = join(home, "user-extension.js")
  writeFileSync(extension, source)
  yield* fakeModelProvider(home, fake, { extensions: [extension] })
  const { tools } = yield* glassToolsBackend("pi-stops")
  const adapter = yield* piAdapter(bundledPi)
  const endings = yield* Queue.unbounded<TurnEnding>()

  const session = yield* adapter.start({
    folder,
    instructions: "Follow the user",
    thread: randomUUID(),
    skills: [],
    tools,
    turnChanged: () => Effect.void,
    workingChanged: () => Effect.void,
    report: (event) =>
      (Predicate.isTagged(event, "TurnEnded")
        ? Queue.offer(endings, event.ended.ending)
        : Effect.void
      ).pipe(Effect.as(false)),
  })

  return { session, ending: Queue.take(endings) }
})

it.live("starts pi when the user's settings already load a tool named ask_user", () =>
  Effect.gen(function* () {
    const { session } = yield* startWithUserExtension(registers("ask_user"))

    assert.isFalse(yield* session.stopped)
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it.live("says why pi stopped while it started", () =>
  Effect.gen(function* () {
    const failed = yield* startWithUserExtension(registers(PI_QUESTION_TOOL)).pipe(Effect.flip)

    assert.include(failed.message, "pi stopped unexpectedly")
    assert.include(failed.message, `Tool "${PI_QUESTION_TOOL}" conflicts with`)
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it.live("fails a Turn with only the error pi stopped on, not the rest of its output", () =>
  Effect.gen(function* () {
    const { session, ending } = yield* startWithUserExtension(
      `export default (pi) => pi.registerCommand("crash", {
  handler: () => {
    console.error("Error: an earlier problem")
    const error = new TypeError("no such session")
    error.output = "x".repeat(5000)
    setTimeout(() => { throw error })
    return new Promise(() => {})
  },
})`,
    )

    yield* session.startTurn("turn-1", {
      prompt: "/crash",
      message: "/crash",
      images: [],
      context: null,
    })

    const failed = yield* ending
    assert.ok(Predicate.isTagged(failed, "Failed"))
    assert.match(failed.reason, /^pi stopped unexpectedly\. .*: TypeError: no such session$/)
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it.live("keeps Glass's tools when pi reloads its extensions", () =>
  Effect.gen(function* () {
    let toolSaid = ""

    const { session, ending } = yield* startWithUserExtension(
      `export default (pi) =>
  pi.registerCommand("reload-extensions", { handler: (_args, ctx) => ctx.reload() })`,
      {
        reply: ({ messages }) => {
          const last = messages.at(-1)

          if (last?.role !== "tool")
            return [{ toolCall: { id: "to-dos", name: "mcp__glass__list_to_dos", arguments: {} } }]

          toolSaid = textOf(last)

          return [{ text: "Done." }]
        },
      },
    )

    yield* session.configure({ model: null, effort: null, permissionMode: "bypassPermissions" })

    for (const message of ["/reload-extensions", "What are my To-dos?"]) {
      yield* session.startTurn(message, { prompt: message, message, images: [], context: null })
      assert.deepStrictEqual(yield* ending, TurnDone.make({}))
    }

    assert.include(toolSaid, "Reply to Sam")
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it("recognises an error line in pi's output, and not a warning or a hint", () => {
  for (const [line, error] of [
    ["\u001b[31mError: First\u001b[39m", "Error: First"],
    ["No models available. Use /login to log in.", "No models available. Use /login to log in."],
    ["Warning: No project session found", null],
    ["Hint: Try again.", null],
  ] as const)
    assert.equal(errorIn(line), error)
})
