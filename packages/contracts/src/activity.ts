import { Schema } from "effect"
import { AgentHarness } from "./harness"
import { PlaceTag } from "./thread"
import { Draft } from "./draft"
import { FollowedRepository } from "./followedRepository"
import { PullRequestRef } from "./pullRequest"
import { ReviewDecision } from "./review"
import { Revision } from "./revision"

export class ActivityLogError extends Schema.TaggedError<ActivityLogError>()("ActivityLogError", {
  message: Schema.String,
}) {}

export class ActivityPullRequest extends Schema.Class<ActivityPullRequest>("ActivityPullRequest")({
  ref: PullRequestRef,
  title: Schema.String,
  revision: Revision,
}) {}

export class ActivityToDo extends Schema.Class<ActivityToDo>("ActivityToDo")({
  id: Schema.Int,
  title: Schema.String,
}) {}

export const PullRequestOpened = Schema.TaggedStruct("PullRequestOpened", {
  pullRequest: ActivityPullRequest,
})

export const FileViewed = Schema.TaggedStruct("FileViewed", {
  pullRequest: ActivityPullRequest,
  path: Schema.String,
})

export const ReviewSubmitted = Schema.TaggedStruct("ReviewSubmitted", {
  pullRequest: ActivityPullRequest,
  decision: ReviewDecision,
  summary: Schema.String,
  drafts: Schema.Array(Draft),
})

export const ReplySent = Schema.TaggedStruct("ReplySent", {
  pullRequest: ActivityPullRequest,
  reviewThreadId: Schema.String,
  body: Schema.String,
})

export const ToDoAdded = Schema.TaggedStruct("ToDoAdded", { toDo: ActivityToDo })

export const ToDoDone = Schema.TaggedStruct("ToDoDone", { toDo: ActivityToDo })

export const ThreadStarted = Schema.TaggedStruct("ThreadStarted", {
  threadId: Schema.String,
  name: Schema.String,
  repository: Schema.NullOr(FollowedRepository),
  machine: PlaceTag,
  harness: AgentHarness,
  message: Schema.String,
})

export const Activity = Schema.Union([
  PullRequestOpened,
  FileViewed,
  ReviewSubmitted,
  ReplySent,
  ToDoAdded,
  ToDoDone,
  ThreadStarted,
])

export type Activity = typeof Activity.Type

export const ACTIVITY_CHART_DAYS = 90

export const ActivityDay = Schema.Struct({
  day: Schema.Int,
  ReviewSubmitted: Schema.Int,
  ReplySent: Schema.Int,
  ThreadStarted: Schema.Int,
  ToDoDone: Schema.Int,
})

export type ActivityDay = typeof ActivityDay.Type

export class LoggedActivity extends Schema.Class<LoggedActivity>("LoggedActivity")({
  id: Schema.Int,
  occurredAt: Schema.DateTimeUtcFromString,
  activity: Activity,
}) {}

export const ACTIVITY_PAGE_SIZE = 100

export class ActivityPage extends Schema.Class<ActivityPage>("ActivityPage")({
  activities: Schema.Array(LoggedActivity),
  viewer: Schema.String,
  nextBeforeId: Schema.NullOr(Schema.Int),
}) {}
