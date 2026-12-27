import { SessionManager } from "@earendil-works/pi-coding-agent"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { vi } from "vite-plus/test"
import { isolatedHome, stubHome } from "../../test/harness"
import type { SessionCopy } from "./adapter"
import { copyFlags } from "./piCopy"

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

const exchange = (session: SessionManager, asked: string, replied: string) => {
  session.appendMessage({ role: "user", content: asked, timestamp: 1 })
  session.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: replied }],
    api: "openai-completions",
    provider: "glass-test",
    model: "gpt-test",
    usage,
    stopReason: "stop",
    timestamp: 2,
  })
}

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, seconds))

const stubDate = Effect.acquireRelease(
  Effect.sync(() => vi.useFakeTimers({ toFake: ["Date"], now: at(0) })),
  () => Effect.sync(() => vi.useRealTimers()),
)

const copyFrom = (thread: string, runningTurnMark: string | null): SessionCopy => ({
  thread,
  runningTurnMark: Effect.succeed(runningTurnMark),
  instructions: "",
})

it.effect("copies a pi session up to its last finished Turn, once", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    stubHome(home)
    yield* stubDate
    const original = SessionManager.create(home)
    exchange(original, "The desk number is 41.", "Noted.")
    vi.setSystemTime(at(10))
    exchange(original, "Now count to ten.", "One, two")

    const copied = (flags: ReadonlyArray<string>, id: string) =>
      JSON.stringify(SessionManager.forkFrom(flags[1]!, home, undefined, { id }).getEntries())

    const midTurn = yield* copyFlags(
      home,
      "side",
      copyFrom(original.getSessionId(), at(10).toISOString()),
    )

    const cut = copied(midTurn, "side")
    assert.include(cut, "The desk number is 41.")
    assert.notInclude(cut, "Now count to ten.")

    const resting = yield* copyFlags(home, "side-2", {
      ...copyFrom(original.getSessionId(), null),
      runningTurnMark: Effect.sync(() => {
        vi.setSystemTime(at(20))
        exchange(original, "Now name the desk.", "Walnut")

        return null
      }),
    })

    const whole = copied(resting, "side-2")
    assert.include(whole, "Now count to ten.")
    assert.notInclude(whole, "Now name the desk.")

    assert.deepStrictEqual(
      yield* copyFlags(home, "side", copyFrom(original.getSessionId(), null)),
      [],
    )
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)

it.effect("refuses to copy a pi session that has no finished Turn", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    stubHome(home)
    yield* stubDate
    const original = SessionManager.create(home)
    exchange(original, "Count to ten.", "One, two")

    for (const copy of [
      copyFrom("missing", null),
      copyFrom(original.getSessionId(), at(0).toISOString()),
    ])
      assert.include(
        (yield* copyFlags(home, "side", copy).pipe(Effect.flip)).message,
        "no agent session to copy yet",
      )
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)
