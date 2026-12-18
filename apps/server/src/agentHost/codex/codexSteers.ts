import { Deferred, Effect, Fiber, FiberSet, Predicate, Result } from "effect"
import { HOST_CONTROL_DEADLINE } from "../../hostControl"
import { HostThreadError, notRunning } from "../protocol"
import type { CodexAppServer } from "./appServer"
import type { RequestParams, ThreadItem } from "./protocol"
import { warn } from "../../diagnosticLog"

export const refusedSteer = new HostThreadError({ message: "Codex didn't take the message in." })

const uncertain = new HostThreadError({
  message: "Codex didn't confirm whether it took the message in.",
  deliveryUncertain: true,
})

interface Pending {
  readonly taken: Deferred.Deferred<void>
  readonly discard: Effect.Effect<void>
}

export const codexSteers = Effect.gen(function* () {
  const sending = yield* FiberSet.make()
  const pending = new Map<string, Pending>()

  const observe = Effect.fnUntraced(function* (item: ThreadItem) {
    if (item.type !== "userMessage" || !item.clientId) return

    const receipt = pending.get(item.clientId)

    if (!receipt) return

    pending.delete(item.clientId)
    yield* Deferred.succeed(receipt.taken, undefined)
  })

  const send = (
    server: CodexAppServer,
    params: RequestParams["turn/steer"],
    hold: Effect.Effect<boolean>,
    discard: Effect.Effect<void>,
  ) => {
    const attempt = Effect.gen(function* () {
      if (!(yield* hold)) return yield* notRunning

      const id = params.clientUserMessageId
      const taken = yield* Deferred.make<void>()
      pending.set(id, { taken, discard })

      const confirmed = yield* server.request("turn/steer", params).pipe(
        Effect.tapError((error) => warn("Codex couldn't confirm a Steer", error)),
        Effect.mapError((error) =>
          Predicate.isTagged(error, "CodexRequestFailed") && error.code !== undefined
            ? refusedSteer
            : uncertain,
        ),
        Effect.flatMap(({ turnId }) =>
          turnId === params.expectedTurnId ? Effect.void : Effect.fail(uncertain),
        ),
        Effect.raceFirst(Deferred.await(taken)),
        Effect.timeoutOrElse({
          duration: HOST_CONTROL_DEADLINE,
          orElse: () => Effect.fail(uncertain),
        }),
        Effect.result,
      )

      if (!pending.has(id) || Result.isSuccess(confirmed)) {
        pending.delete(id)

        return undefined
      }

      if (!confirmed.failure.deliveryUncertain) {
        pending.delete(id)
        yield* discard
      }

      return yield* confirmed.failure
    })

    return FiberSet.run(sending, attempt).pipe(Effect.flatMap(Fiber.join))
  }

  const finish = Effect.gen(function* () {
    yield* FiberSet.awaitEmpty(sending)

    for (const receipt of pending.values()) yield* receipt.discard
    pending.clear()
  })

  return { send, observe, finish }
})
