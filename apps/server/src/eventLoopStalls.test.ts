import { assert, it } from "@effect/vitest"
import { Clock, Effect, Layer, Predicate, Tracer } from "effect"
import { TestClock } from "effect/testing"
import { EventLoopStalls, LOGGED_STALL_MS, SUSPEND_MS, TICK_MS } from "./eventLoopStalls"
import { wideEvents } from "./wideEvents"

const millis = (ms: number) => BigInt(ms) * 1_000_000n

for (const tracing of [true, false])
  it.effect(`routes stalls at each threshold with tracing ${tracing ? "on" : "off"}`, () =>
    Effect.gen(function* () {
      const testClock = yield* TestClock.testClockWith(Effect.succeed)
      let blocked = 0n

      const blockingClock: Clock.Clock = {
        ...testClock,
        currentTimeNanosUnsafe: () => testClock.currentTimeNanosUnsafe() + blocked,
        currentTimeNanos: Effect.sync(() => testClock.currentTimeNanosUnsafe() + blocked),
        monotonicTimeNanosUnsafe: () => testClock.monotonicTimeNanosUnsafe() + blocked,
        monotonicTimeNanos: Effect.sync(() => testClock.monotonicTimeNanosUnsafe() + blocked),
      }

      const lines: Array<string> = []
      const spans: Array<{ readonly span: Tracer.NativeSpan; readonly root: boolean }> = []

      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options)
          spans.push({ span, root: options.root })

          return span
        },
      })

      yield* Layer.build(EventLoopStalls).pipe(
        Effect.provideService(Clock.Clock, blockingClock),
        Effect.provide(wideEvents("backend", (text) => lines.push(text))),
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.withTracerEnabled(tracing),
      )

      yield* TestClock.adjust(TICK_MS)

      for (const delay of [
        49,
        50,
        LOGGED_STALL_MS - 1,
        LOGGED_STALL_MS,
        SUSPEND_MS - 1,
        SUSPEND_MS,
      ]) {
        blocked += millis(delay)
        yield* TestClock.adjust(TICK_MS)
      }

      assert.deepStrictEqual(
        spans.map(({ span, root }) => [
          span.name,
          root,
          span.attributes.get("delay_ms"),
          Predicate.isTagged(span.status, "Ended")
            ? span.status.endTime - span.status.startTime
            : undefined,
        ]),
        [
          ...(tracing
            ? [
                ["backend.stall", false, 50, millis(50)],
                ["backend.stall", false, 999, millis(999)],
              ]
            : []),
          ["backend.stall", true, 1000, millis(1000)],
          ["backend.stall", true, 59999, millis(59999)],
        ],
      )
      const logged = spans.find(({ root }) => root)!.span.status
      const start = millis(5 * TICK_MS + 49 + 50 + 999)
      assert.strictEqual(logged.startTime, start)
      assert(Predicate.isTagged(logged, "Ended"))
      assert.strictEqual(logged.endTime, start + millis(LOGGED_STALL_MS))
      assert.isTrue(spans.every(({ span }) => span.sampled === tracing))
      assert.deepStrictEqual(
        lines.map((line) => JSON.parse(line).delay_ms),
        [1000, 59999],
      )
    }).pipe(Effect.scoped),
  )
