import { SessionManager } from "@earendil-works/pi-coding-agent"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Predicate } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { lastUserText } from "../../test/fakeModelProvider"
import { isolatedHome, stubHome } from "../../test/harness"
import { livePi } from "../../test/livePi"
import type { RunningTurn, SessionCopy } from "./adapter"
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

const copyFrom = (
  thread: string,
  running: RunningTurn | null,
  leavesOut: SessionCopy["leavesOut"] = () => Effect.void,
): SessionCopy => ({
  thread,
  runningTurn: Effect.succeed(running),
  leavesOut,
  instructions: "",
})

const turnAt = (id: string, seconds: number) => ({ id, mark: at(seconds).toISOString() })

for (const { when, running, meanwhile, has, lacks, leftOut } of [
  {
    when: "to its end while the Thread rests",
    running: null,
    meanwhile: null,
    has: ["Asked 1", "Asked 2"],
    lacks: [],
    leftOut: null,
  },
  {
    when: "without the Turn that runs all along",
    running: turnAt("turn-2", 10),
    meanwhile: null,
    has: ["Asked 1"],
    lacks: ["Asked 2"],
    leftOut: "turn-2",
  },
  {
    when: "without a Turn that starts during the copy",
    running: null,
    meanwhile: { asked: "Asked 3", next: turnAt("turn-3", 20) },
    has: ["Asked 1", "Asked 2"],
    lacks: ["Asked 3"],
    leftOut: "turn-3",
  },
  {
    when: "with all of a Turn that ends during the copy",
    running: turnAt("turn-2", 10),
    meanwhile: { asked: "Steered 2", next: null },
    has: ["Asked 1", "Asked 2", "Steered 2"],
    lacks: [],
    leftOut: null,
  },
  {
    when: "with a Turn that ends during the copy, but not the next one",
    running: turnAt("turn-2", 10),
    meanwhile: { asked: "Asked 3", next: turnAt("turn-3", 20) },
    has: ["Asked 1", "Asked 2"],
    lacks: ["Asked 3"],
    leftOut: "turn-3",
  },
])
  it.effect(`copies a pi session once, ${when}`, () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      stubHome(home)
      yield* stubDate
      const original = SessionManager.create(home)
      exchange(original, "Asked 1", "Replied 1")
      vi.setSystemTime(at(10))
      exchange(original, "Asked 2", "Replied 2")

      const leavesOut: Array<string | null> = []
      let looks = 0

      const flags = yield* copyFlags(home, "side", {
        ...copyFrom(original.getSessionId(), null, (turnId) =>
          Effect.sync(() => void leavesOut.push(turnId)),
        ),
        runningTurn: Effect.sync(() => {
          looks += 1

          if (looks === 1 || meanwhile === null) return running

          if (looks === 2) {
            vi.setSystemTime(at(20))
            exchange(original, meanwhile.asked, "Replied")
          }

          return meanwhile.next
        }),
      })

      const copied = JSON.stringify(
        SessionManager.forkFrom(flags[1]!, home, undefined, { id: "side" }).getEntries(),
      )

      for (const text of has) assert.include(copied, text)

      for (const text of lacks) assert.notInclude(copied, text)
      assert.deepStrictEqual(leavesOut, [leftOut])

      assert.deepStrictEqual(
        yield* copyFlags(home, "side", copyFrom(original.getSessionId(), null)),
        [],
      )
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )

it.live("a side chat beside a running pi names that Turn, and has the Turns before it", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const heard: Array<string> = []

    const { provider, open } = yield* livePi(yield* isolatedHome, {
      output: "Replied.",
      hang: (input) => {
        heard.push(JSON.stringify(input.messages))
        const holds = lastUserText(input).includes("Asked 2")

        if (holds) Deferred.doneUnsafe(reached, Effect.void)

        return holds
      },
    })

    const main = yield* open()
    yield* main.send("turn-1", "Asked 1")
    yield* main.ending
    assert.isNull(yield* main.session.runningTurn)

    const leavesOut: Array<string | null> = []

    const copy = {
      thread: main.thread,
      runningTurn: main.session.runningTurn,
      leavesOut: (turnId: string | null) => Effect.sync(() => void leavesOut.push(turnId)),
      instructions: "",
    }

    const running = yield* Effect.forkChild(main.send("turn-2", "Asked 2"))
    yield* Deferred.await(reached)

    const beside = yield* open(copy)
    yield* beside.send("side-1", "Asked beside")
    yield* beside.ending
    assert.include(heard.at(-1), "Asked 1")
    assert.notInclude(heard.at(-1), "Asked 2")

    yield* provider.release({
      output: (input) => {
        heard.push(JSON.stringify(input.messages))

        return "Replied."
      },
    })
    yield* Fiber.join(running)
    yield* main.ending

    const after = yield* open(copy)
    yield* after.send("side-2", "Asked after")
    yield* after.ending
    assert.include(heard.at(-1), "Asked 2")
    assert.deepStrictEqual(leavesOut, ["turn-2", null])
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it.live("a message an extension handles isn't taken by the agent, but the next one is", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const { open } = yield* livePi(home, { output: "Replied." })
    const extensions = join(home, ".pi", "agent", "extensions")
    mkdirSync(extensions, { recursive: true })
    writeFileSync(
      join(extensions, "status.js"),
      `export default (pi) => pi.registerCommand("status", { handler: async () => {} })`,
    )

    const pi = yield* open()
    assert.equal(yield* pi.send("turn-1", "/status"), "notTaken")
    assert.isTrue(Predicate.isTagged(yield* pi.ending, "Done"))
    assert.equal(yield* pi.send("turn-2", "Say hello"), "taken")
    yield* pi.ending
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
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
      copyFrom(original.getSessionId(), turnAt("turn-1", 0)),
    ])
      assert.include(
        (yield* copyFlags(home, "side", copy).pipe(Effect.flip)).message,
        "no agent session to copy yet",
      )
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)
