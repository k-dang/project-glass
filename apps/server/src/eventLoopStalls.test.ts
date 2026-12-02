import { assert, it } from "@effect/vitest"
import { Clock, Effect, Layer, Predicate, Tracer } from "effect"
import { TestClock } from "effect/testing"
import { EventLoopStalls, LOGGED_STALL_MS, SUSPEND_MS, TICK_MS } from "./eventLoopStalls"

const millis = (ms: number) => BigInt(ms) * 1_000_000n

it.effect("records each stall as a span over the time the event loop was blocked", () =>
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
      Effect.provideService(Tracer.Tracer, tracer),
    )

    yield* TestClock.adjust(TICK_MS)
    blocked += millis(30)
    yield* TestClock.adjust(TICK_MS)
    assert.lengthOf(spans, 0)

    blocked += millis(120)
    yield* TestClock.adjust(TICK_MS)
    blocked += millis(LOGGED_STALL_MS)
    yield* TestClock.adjust(TICK_MS)
    blocked += millis(SUSPEND_MS)
    yield* TestClock.adjust(TICK_MS)

    assert.deepStrictEqual(
      spans.map(({ span, root }) => ({
        name: span.name,
        root,
        delayMs: span.attributes.get("delay_ms"),
        startTime: span.status.startTime,
        endTime: Predicate.isTagged(span.status, "Ended") ? span.status.endTime : undefined,
      })),
      [
        {
          name: "backend.stall",
          root: false,
          delayMs: 120,
          startTime: millis(3 * TICK_MS + 30),
          endTime: millis(3 * TICK_MS + 150),
        },
        {
          name: "backend.stall",
          root: true,
          delayMs: LOGGED_STALL_MS,
          startTime: millis(4 * TICK_MS + 150),
          endTime: millis(4 * TICK_MS + 150 + LOGGED_STALL_MS),
        },
      ],
    )
  }).pipe(Effect.scoped),
)
