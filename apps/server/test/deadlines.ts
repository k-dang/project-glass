import { Clock, Duration, Effect, Latch, Queue } from "effect"

export const watchDeadlines = (deadline: number) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock
    const set = yield* Queue.unbounded<void>()

    const sleep = (duration: Duration.Duration) =>
      Duration.toMillis(duration) === deadline
        ? Queue.offer(set, undefined).pipe(Effect.andThen(clock.sleep(duration)))
        : clock.sleep(duration)

    const watched: Clock.Clock = Object.assign(Object.create(clock), { sleep })

    return { watched, deadlineSet: Queue.take(set) }
  })

const nearDeadline = (millis: number, deadline: number) =>
  millis > deadline * 0.9 && millis <= deadline

export const gateDeadline = (deadline: number) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock
    const set = yield* Queue.unbounded<number>()
    const passes = yield* Queue.unbounded<void>()
    let passed = 0

    const pass = Queue.take(passes).pipe(
      Effect.andThen(
        Effect.sync(() => {
          passed++
        }),
      ),
    )

    const sleep = (duration: Duration.Duration) =>
      nearDeadline(Duration.toMillis(duration), deadline)
        ? Effect.suspend(() => Queue.offer(set, passed)).pipe(Effect.andThen(pass))
        : clock.sleep(duration)

    const gated: Clock.Clock = Object.assign(Object.create(clock), { sleep })

    return {
      gated,
      deadlineSet: Queue.take(set),
      passDeadline: Queue.offer(passes, undefined).pipe(Effect.asVoid),
    }
  })

export const withGatedDeadline = <A, E, R>(
  deadline: Duration.Duration,
  test: (gate: {
    readonly deadlineSet: Effect.Effect<number>
    readonly passDeadline: Effect.Effect<void>
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { gated, ...gate } = yield* gateDeadline(Duration.toMillis(deadline))

    return yield* test(gate).pipe(Effect.provideService(Clock.Clock, gated))
  })

export const withWatchedClock = <A, E, R>(
  deadline: Duration.Duration,
  test: (deadlineSet: Effect.Effect<void>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { watched, deadlineSet } = yield* watchDeadlines(Duration.toMillis(deadline))

    return yield* test(deadlineSet).pipe(Effect.provideService(Clock.Clock, watched))
  })

export const withSkippableWaits = <A, E, R>(
  wait: Duration.Duration,
  test: (skipWaits: Effect.Effect<void>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock
    const skipping = yield* Latch.make()

    const sleep = (duration: Duration.Duration) =>
      Duration.equals(duration, wait) ? skipping.await : clock.sleep(duration)

    const skippable: Clock.Clock = Object.assign(Object.create(clock), { sleep })

    return yield* test(skipping.open.pipe(Effect.asVoid)).pipe(
      Effect.provideService(Clock.Clock, skippable),
    )
  })
