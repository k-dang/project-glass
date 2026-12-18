import { Clock, Context, Effect, Exit, Layer, Option, Tracer } from "effect"
import { tracingDetails } from "./wideEvents"

export const TICK_MS = 20

const STALL_MS = 50

export const LOGGED_STALL_MS = 1000

export const SUSPEND_MS = 60_000

const nanosPerMilli = 1_000_000n

const tickNanos = BigInt(TICK_MS) * nanosPerMilli

const stallNanos = BigInt(STALL_MS) * nanosPerMilli

const suspendNanos = BigInt(SUSPEND_MS) * nanosPerMilli

const loggedStallNanos = BigInt(LOGGED_STALL_MS) * nanosPerMilli

const stallDestination = (delay: bigint) => {
  if (delay < stallNanos || delay >= suspendNanos) return undefined

  return delay >= loggedStallNanos ? "log-and-trace" : "trace"
}

const watchStalls = Effect.gen(function* () {
  const tracer = yield* Tracer.Tracer
  const tracing = yield* tracingDetails
  let last = yield* Clock.monotonicTimeNanos

  while (true) {
    yield* Effect.sleep(TICK_MS)

    const now = yield* Clock.monotonicTimeNanos
    const delay = now - last - tickNanos
    last = now

    const destination = stallDestination(delay)

    if (destination === undefined || (destination === "trace" && !tracing)) continue

    const endTime = yield* Clock.currentTimeNanos
    const delayMs = Number(delay / nanosPerMilli)

    const span = tracer.span({
      name: "backend.stall",
      parent: Option.none(),
      annotations: Context.empty(),
      links: [],
      startTime: endTime - delay,
      kind: "internal",
      root: destination === "log-and-trace",
      sampled: tracing,
    })

    span.attribute("delay_ms", delayMs)
    span.end(endTime, Exit.void)
  }
})

export const EventLoopStalls = Layer.effectDiscard(Effect.forkScoped(watchStalls))
