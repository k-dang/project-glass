import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { TurnDone } from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { type FakeModelSettings, textOf } from "../../test/fakeModelProvider"
import { isolatedHome } from "../../test/harness"
import { livePi } from "../../test/livePi"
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
  const extension = join(home, "user-extension.js")
  writeFileSync(extension, source)
  const pi = yield* livePi(home, fake, { extensions: [extension] })

  return yield* pi.open()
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
    const { send, ending } = yield* startWithUserExtension(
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

    yield* send("turn-1", "/crash")

    const failed = yield* ending
    assert.ok(Predicate.isTagged(failed, "Failed"))
    assert.match(failed.reason, /^pi stopped unexpectedly\. .*: TypeError: no such session$/)
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it.live("keeps Glass's tools when pi reloads its extensions", () =>
  Effect.gen(function* () {
    let toolSaid = ""

    const { session, send, ending } = yield* startWithUserExtension(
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
      yield* send(message, message)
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
