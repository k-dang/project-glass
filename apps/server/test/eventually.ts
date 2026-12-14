import { Effect, Exit } from "effect"
import { nativeSleep, waitLimit } from "./until.ts"

export const eventually = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const deadline = Date.now() + waitLimit

    while (true) {
      const exit = yield* Effect.exit(check)

      if (Exit.isSuccess(exit) || Date.now() > deadline) return yield* exit
      yield* nativeSleep(20)
    }
  })
