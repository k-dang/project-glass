import { Schema } from "effect"
import { GitHubUnavailable } from "./connection"
import { PullRequestRef, PullRequestState } from "./pullRequest"
import { PullRequestSummary } from "./pullRequestList"
import { Revision } from "./revision"

export class QueuedPullRequest extends Schema.Class<QueuedPullRequest>("QueuedPullRequest")({
  id: Schema.String,
  queuedAt: Schema.DateTimeUtcFromString,
  pullRequest: PullRequestSummary,
  state: PullRequestState,
  revision: Schema.NullOr(Revision),
  openedSinceQueued: Schema.Boolean,
  problem: Schema.NullOr(GitHubUnavailable),
}) {}

export const ReviewQueue = Schema.Array(QueuedPullRequest)

export const canRunReviewQueueWork = <
  Row extends {
    readonly state: typeof PullRequestState.Type
    readonly revision: Revision | null
    readonly problem: GitHubUnavailable | null
  },
>(
  row: Row,
): row is Row & { readonly revision: Revision; readonly problem: null } =>
  row.problem === null && row.revision !== null && row.state !== "closed" && row.state !== "merged"

export type ReviewQueue = typeof ReviewQueue.Type

export class ReviewQueueAddition extends Schema.Class<ReviewQueueAddition>("ReviewQueueAddition")({
  added: Schema.Array(PullRequestRef),
  alreadyQueued: Schema.Array(PullRequestRef),
  notFound: Schema.Array(PullRequestRef),
}) {}

export class ReviewQueueError extends Schema.TaggedError<ReviewQueueError>()("ReviewQueueError", {
  message: Schema.String,
}) {}
