import { defaultSubscriptionKinds, PullRequestRef, PullRequestSubject } from "@glass/contracts"
import { DateTime, Effect, Layer, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { withUnit } from "./wideEvents"
import { PullRequestMirror } from "./PullRequestMirror"
import { Subscriptions } from "./Subscriptions"
import { pullRequestsOpenedBy } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { warn } from "./diagnosticLog"

const Opened = Schema.Struct({
  threadId: Schema.String,
  pullRequest: PullRequestRef,
  openedAt: Schema.DateTimeUtc,
})

const sameOpened = Schema.toEquivalence(Schema.Array(Opened))

export const SubscribeToOpenedPullRequests = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const threads = yield* Threads
    const mirror = yield* PullRequestMirror
    const subscriptions = yield* Subscriptions

    const subscribeOnce = ({ threadId, pullRequest, openedAt }: typeof Opened.Type) => {
      const through = DateTime.formatIso(openedAt)

      return Effect.gen(function* () {
        const claimed = yield* sql`
          UPDATE thread SET subscribed_through = ${through}
          WHERE id = ${threadId}
            AND (subscribed_through IS NULL OR subscribed_through < ${through})
          RETURNING id
        `

        if (claimed.length > 0)
          yield* subscriptions.follow(
            threadId,
            PullRequestSubject.make({ pullRequest }),
            defaultSubscriptionKinds,
            "This Thread's own PR.",
            openedAt,
          )
      }).pipe(
        sql.withTransaction,
        Effect.catch((error) => warn("Couldn't subscribe a Thread to the PR it opened", error)),
      )
    }

    yield* Stream.zipLatest(threads.watch(), mirror.changes).pipe(
      Stream.map(([listed, mirrored]) => pullRequestsOpenedBy(listed, mirrored)),
      Stream.changesWith(sameOpened),
      Stream.runForEach((opened) =>
        Effect.forEach(opened, subscribeOnce, { concurrency: 1, discard: true }).pipe(
          withUnit("SubscribeToOpenedPullRequests"),
        ),
      ),
      Effect.forkScoped,
    )
  }),
)
