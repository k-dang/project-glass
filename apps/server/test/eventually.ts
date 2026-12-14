import { Effect, Exit } from "effect"
import { waitLimit } from "./until.ts"

const nativeSleep = (millis: number) =>
  Effect.callback<void>((resume) => {
    const timer = setTimeout(() => resume(Effect.void), millis)

    return Effect.sync(() => clearTimeout(timer))
  })

export const eventually = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const deadline = Date.now() + waitLimit

    while (true) {
      const exit = yield* Effect.exit(check)

      if (Exit.isSuccess(exit) || Date.now() > deadline) return yield* exit
      yield* nativeSleep(20)
    }
  })
