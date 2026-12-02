import { Clock, Context, Effect, Exit, Layer, Option, Tracer } from "effect"

export const TICK_MS = 20

const STALL_MS = 50

export const LOGGED_STALL_MS = 1000

export const SUSPEND_MS = 60_000

const nanosPerMilli = 1_000_000n

const tickNanos = BigInt(TICK_MS) * nanosPerMilli

const stallNanos = BigInt(STALL_MS) * nanosPerMilli

const suspendNanos = BigInt(SUSPEND_MS) * nanosPerMilli

const watchStalls = Effect.gen(function* () {
  const tracer = yield* Tracer.Tracer
  let last = yield* Clock.monotonicTimeNanos

  while (true) {
    yield* Effect.sleep(TICK_MS)

    const now = yield* Clock.monotonicTimeNanos
    const delay = now - last - tickNanos
    last = now

    // WARNING: On Windows, process.hrtime keeps counting while the machine sleeps, so a delay this long is a suspend, not a stall.
    if (delay < stallNanos || delay >= suspendNanos) continue

    const endTime = yield* Clock.currentTimeNanos
    const delayMs = Number(delay / nanosPerMilli)

    const span = tracer.span({
      name: "backend.stall",
      parent: Option.none(),
      annotations: Context.empty(),
      links: [],
      startTime: endTime - delay,
      kind: "internal",
      // WARNING: wideEvents' unitTracer writes every root span to backend.log, so only a stall long enough to freeze Glass visibly gets one; shorter stalls go out over OTLP alone.
      root: delayMs >= LOGGED_STALL_MS,
      sampled: true,
    })

    span.attribute("delay_ms", delayMs)
    span.end(endTime, Exit.void)
  }
})

export const EventLoopStalls = Layer.effectDiscard(Effect.forkScoped(watchStalls))
