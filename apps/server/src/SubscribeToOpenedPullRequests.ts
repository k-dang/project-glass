import { defaultSubscriptionKinds, PullRequestRef, PullRequestSubject } from "@glass/contracts"
import { Effect, Layer, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { withUnit } from "./wideEvents"
import { Subscriptions } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { warn } from "./diagnosticLog"
import { WriteLock } from "./writeLock"

const decodeUnsubscribed = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      ...PullRequestRef.fields,
      openedAt: Schema.DateTimeUtcFromString,
    }),
  ),
)

const subscribeLock = WriteLock.single("SubscribeToOpenedPullRequests.subscribe")

export const SubscribeToOpenedPullRequests = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const pullRequests = yield* ThreadPullRequests
    const subscriptions = yield* Subscriptions

    const unsubscribed = sql`
      SELECT thread_id AS threadId, owner, repo, number, opened_at AS openedAt
      FROM thread_pull_request
      WHERE subscribed = 0 AND ended IS NULL
      ORDER BY opened_at
    `.pipe(Effect.flatMap(decodeUnsubscribed))

    const subscribe = ({
      threadId,
      owner,
      repo,
      number,
      openedAt,
    }: Effect.Success<typeof unsubscribed>[number]) =>
      Effect.gen(function* () {
        const claimed = yield* sql`
          UPDATE thread_pull_request SET subscribed = 1
          WHERE thread_id = ${threadId} AND owner = ${owner} AND repo = ${repo}
            AND number = ${number}
          RETURNING thread_id
        `

        if (claimed.length === 0) return

        yield* subscriptions.follow(
          threadId,
          PullRequestSubject.make({ pullRequest: new PullRequestRef({ owner, repo, number }) }),
          defaultSubscriptionKinds,
          "This Thread's own PR.",
          openedAt,
        )
      }).pipe(
        sql.withTransaction,
        Effect.catch((error) => warn("Couldn't subscribe a Thread to the PR it opened", error)),
      )

    yield* pullRequests.saves().pipe(
      Stream.runForEach(() =>
        subscribeLock
          .step({
            check: unsubscribed,
            save: Effect.forEach(subscribe, { concurrency: 1, discard: true }),
            apply: () => subscribeLock.held,
          })
          .pipe(
            Effect.catch((error) => warn("Couldn't read the PRs to subscribe Threads to", error)),
            withUnit("SubscribeToOpenedPullRequests"),
          ),
      ),
      Effect.forkScoped,
    )
  }),
)
