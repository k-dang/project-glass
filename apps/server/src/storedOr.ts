import { Effect, type PlatformError, Predicate, type Schema } from "effect"
import type { SqlError } from "effect/sql"
import { warn } from "./diagnosticLog"

export type StorageCause = SqlError.SqlError | Schema.SchemaError | PlatformError.PlatformError

const isStorageCause = Predicate.or(
  Predicate.or(Predicate.isTagged("SqlError"), Predicate.isTagged("SchemaError")),
  Predicate.isTagged("PlatformError"),
)

const isOther = <E>(cause: E): cause is Exclude<E, StorageCause> => !isStorageCause(cause)

export type Stored<F> = ReturnType<typeof storedOr<F>>

export const storedOr =
  <F>(failure: () => F) =>
  (what: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((cause): Effect.Effect<never, F | Exclude<E, StorageCause>> =>
        isOther(cause)
          ? Effect.fail(cause)
          : warn(`Couldn't ${what}`, cause).pipe(Effect.andThen(Effect.fail(failure()))),
      ),
    )
