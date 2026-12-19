import { Effect, type PlatformError, Predicate, type Schema } from "effect"
import type { SqlError } from "effect/sql"
import { warnStorage } from "./diagnosticLog"
import type { LiteralText } from "./unitFields"

export type StorageCause = SqlError.SqlError | Schema.SchemaError | PlatformError.PlatformError

const isStorageCause = Predicate.or(
  Predicate.or(Predicate.isTagged("SqlError"), Predicate.isTagged("SchemaError")),
  Predicate.isTagged("PlatformError"),
)

const isOther = <E>(cause: E): cause is Exclude<E, StorageCause> => !isStorageCause(cause)

export type Stored<F> = ReturnType<typeof storedOr<F>>

export const storedOr =
  <F>(failure: () => F) =>
  <const Action extends string>(what: Action & LiteralText<NoInfer<Action>>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((cause): Effect.Effect<never, F | Exclude<E, StorageCause>> =>
        isOther(cause)
          ? Effect.fail(cause)
          : warnStorage<Action>(what, cause).pipe(Effect.andThen(Effect.fail(failure()))),
      ),
    )
