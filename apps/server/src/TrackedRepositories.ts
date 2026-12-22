import { FollowedRepository, repositoryKey, SettingsError } from "@glass/contracts"
import { Array as Arr, Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { FollowedRepositories } from "./FollowedRepositories"
import { storedOr } from "./storedOr"

const decodeRepositories = Schema.decodeUnknownEffect(Schema.Array(FollowedRepository))

const stored = storedOr(
  () =>
    new SettingsError({
      message: "Couldn't read which repositories your Threads work in. Try again.",
    }),
)

export class TrackedRepositories extends Context.Service<
  TrackedRepositories,
  { readonly list: Effect.Effect<ReadonlyArray<FollowedRepository>, SettingsError> }
>()("@glass/server/TrackedRepositories") {
  static readonly layer = Layer.effect(
    TrackedRepositories,
    Effect.gen(function* () {
      const followed = yield* FollowedRepositories
      const sql = yield* SqlClient.SqlClient

      const ofThreads = sql`
        SELECT DISTINCT owner, repo FROM thread
        WHERE owner IS NOT NULL AND review_brief IS NULL
        ORDER BY owner, repo
      `.pipe(Effect.flatMap(decodeRepositories), stored("read the repositories Threads work in"))

      return TrackedRepositories.of({
        list: Effect.gen(function* () {
          return Arr.dedupeWith(
            [...(yield* followed.list()), ...(yield* ofThreads)],
            (a, b) => repositoryKey(a) === repositoryKey(b),
          )
        }),
      })
    }),
  )
}
