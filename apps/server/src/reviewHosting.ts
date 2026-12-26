import { PullRequestRef, Revision, ThreadError } from "@glass/contracts"
import { Effect, type FileSystem, Option, Schedule, Schema } from "effect"
import type { SqlClient } from "effect/sql"
import { boundHostCall } from "./hostControl"
import { ReviewBrief } from "./agentHost/protocol"
import { checkoutProblem, type Checkouts } from "./Checkouts"
import type { Stored } from "./storedOr"
import { WriteLock } from "./writeLock"
import type { LocalPlacement } from "./LocalPlacement"
import { asThreadError, type PlacedThread, type ThreadHosting } from "./Placement"

const checkoutLock = WriteLock.keyed("reviewHosting.checkout")

const ReviewedRevision = Schema.Struct({ pullRequest: PullRequestRef, revision: Revision })

export type ReviewedRevision = typeof ReviewedRevision.Type

const BriefJson = Schema.fromJsonString(ReviewBrief)

const ReviewedJson = Schema.fromJsonString(ReviewedRevision)

const encodeBrief = Schema.encodeSync(BriefJson)

const encodeReviewed = Schema.encodeSync(ReviewedJson)

const decodeReview = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ brief: BriefJson, reviewed: ReviewedJson })),
)

export const reviewColumns = (brief: ReviewBrief, reviewed: ReviewedRevision) => ({
  review_brief: encodeBrief(brief),
  reviewed_revision: encodeReviewed(reviewed),
})

export const stopOnHost = (hosting: ThreadHosting, row: PlacedThread) =>
  hosting.connectedHost(row).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (host) =>
          host
            .StopThread({ threadId: row.thread.id })
            .pipe(boundHostCall, Effect.mapError(asThreadError)),
      }),
    ),
  )

export const reviewThreadHosting = (services: {
  readonly sql: SqlClient.SqlClient
  readonly fs: FileSystem.FileSystem
  readonly checkouts: typeof Checkouts.Service
  readonly localPlacement: typeof LocalPlacement.Service
  readonly stored: Stored<ThreadError>
}) => {
  const { sql, fs, checkouts, localPlacement, stored } = services

  const review = (threadId: string) =>
    sql`SELECT review_brief AS brief, reviewed_revision AS reviewed FROM thread WHERE id = ${threadId}`.pipe(
      Effect.flatMap(decodeReview),
      stored("read the Agent review a Thread runs"),
      Effect.flatMap(([found]) =>
        found === undefined
          ? Effect.fail(new ThreadError({ message: "This Thread was removed." }))
          : Effect.succeed(found),
      ),
    )

  const restoreCheckout = ({ thread, folder }: PlacedThread) =>
    checkoutLock.exclusive(
      thread.id,
      Effect.gen(function* () {
        if (yield* fs.exists(folder).pipe(Effect.orElseSucceed(() => false))) return

        const { reviewed } = yield* review(thread.id)

        yield* checkouts.checkoutInto(reviewed.pullRequest, reviewed.revision, folder).pipe(
          Effect.scoped,
          Effect.mapError((error) => new ThreadError({ message: checkoutProblem(error)[1] })),
        )
      }),
    )

  const hosting: ThreadHosting = {
    prepareHost: (row) =>
      restoreCheckout(row).pipe(Effect.andThen(localPlacement.prepareHost(row))),
    hostIfPrepared: () => Effect.succeedNone,
    connectedHost: localPlacement.connectedHost,
    baseRef: localPlacement.baseRef,
    remove: ({ thread, folder }) =>
      checkoutLock.exclusive(
        thread.id,
        // WARNING: Windows refuses to delete a folder while the agent that was just stopped still exits in it, and Claude's SDK waits up to 7 seconds to kill it.
        fs
          .remove(folder, { recursive: true, force: true })
          .pipe(
            Effect.retry({ times: 40, schedule: Schedule.spaced("200 millis") }),
            stored("remove an Agent review's checkout"),
          ),
      ),
  }

  return {
    hosting,
    brief: (threadId: string) => review(threadId).pipe(Effect.map(({ brief }) => brief)),
    dropCheckout: (row: PlacedThread) =>
      stopOnHost(hosting, row).pipe(Effect.andThen(hosting.remove(row))),
  }
}
