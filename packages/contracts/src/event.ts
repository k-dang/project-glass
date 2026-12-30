import { Schema, Struct } from "effect"
import { PullRequestRef } from "./pullRequest"
import { AskedQuestion } from "./question"
import { ThreadReport } from "./report"

export class EventLogError extends Schema.TaggedError<EventLogError>()("EventLogError", {
  message: Schema.String,
}) {}

export const EventSource = Schema.Literals(["github", "glass", "clock"])

export type EventSource = typeof EventSource.Type

export const FailingCheck = Schema.Struct({
  name: Schema.String,
  url: Schema.NullOr(Schema.String),
})

export type FailingCheck = typeof FailingCheck.Type

export const ReviewThreadComment = Schema.Struct({
  id: Schema.String,
  author: Schema.String,
  body: Schema.String,
})

export const WaitingReviewThread = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Int),
  comments: Schema.NonEmptyArray(ReviewThreadComment),
})

export type WaitingReviewThread = typeof WaitingReviewThread.Type

export const ChecksPassedEvent = Schema.TaggedStruct("ChecksPassed", {
  pullRequest: PullRequestRef,
  head: Schema.String,
})

export const ChecksFailedEvent = Schema.TaggedStruct("ChecksFailed", {
  pullRequest: PullRequestRef,
  head: Schema.String,
  checks: Schema.NonEmptyArray(FailingCheck),
})

export const ReviewFeedbackEvent = Schema.TaggedStruct("ReviewFeedback", {
  pullRequest: PullRequestRef,
  reviewThreads: Schema.NonEmptyArray(WaitingReviewThread),
})

export const UserCommentEvent = Schema.TaggedStruct("UserComment", {
  pullRequest: PullRequestRef,
  id: Schema.String,
  body: Schema.String,
  postedAt: Schema.DateTimeUtcFromString,
  reviewThread: Schema.NullOr(Schema.Struct(Struct.omit(WaitingReviewThread.fields, ["comments"]))),
})

export const ChangesRequestedEvent = Schema.TaggedStruct("ChangesRequested", {
  pullRequest: PullRequestRef,
  reviewers: Schema.NonEmptyArray(Schema.String),
})

export const MergeConflictEvent = Schema.TaggedStruct("MergeConflict", {
  pullRequest: PullRequestRef,
  base: Schema.String,
})

export const MergeConflictClearedEvent = Schema.TaggedStruct("MergeConflictCleared", {
  pullRequest: PullRequestRef,
})

export const PullRequestMergedEvent = Schema.TaggedStruct("PullRequestMerged", {
  pullRequest: PullRequestRef,
  mergedAt: Schema.DateTimeUtcFromString,
})

export const PullRequestClosedEvent = Schema.TaggedStruct("PullRequestClosed", {
  pullRequest: PullRequestRef,
  closedAt: Schema.DateTimeUtcFromString,
})

const endedTurn = {
  threadId: Schema.String,
  name: Schema.String,
  endedAt: Schema.DateTimeUtcFromString,
}

export const ThreadFinishedEvent = Schema.TaggedStruct("ThreadFinished", {
  ...endedTurn,
  report: Schema.optionalKey(ThreadReport),
  lastMessage: Schema.optionalKey(Schema.String),
  askedByUser: Schema.optionalKey(Schema.Literal(true)).annotate({
    description:
      "Every message the Thread got since its last finish was the user's, so the user already saw the answer there.",
  }),
  planOnIssueOf: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The id of the Lead whose Issue waits on the user with this Thread's plan, so it gets no Update.",
    }),
  ),
})

export const ThreadFailedEvent = Schema.TaggedStruct("ThreadFailed", {
  ...endedTurn,
  reason: Schema.String,
})

export const ThreadPullRequestMergedEvent = Schema.TaggedStruct("ThreadPullRequestMerged", {
  threadId: Schema.String,
  name: Schema.String,
  pullRequest: PullRequestRef,
  mergedAt: Schema.DateTimeUtcFromString,
  doneIssueOf: Schema.optionalKey(
    Schema.String.annotate({
      description: "The id of the Lead whose Issue is Done with this merge, so it gets no Update.",
    }),
  ),
  leavesIssues: Schema.optionalKey(
    Schema.NonEmptyArray(Schema.Int).annotate({
      description:
        "The Lead's other Issues still in progress that this PR carried too, or that waited for an Issue it finished.",
    }),
  ),
})

export const ThreadPullRequestClosedEvent = Schema.TaggedStruct("ThreadPullRequestClosed", {
  threadId: Schema.String,
  name: Schema.String,
  pullRequest: PullRequestRef,
  closedAt: Schema.DateTimeUtcFromString,
})

export const ThreadWaitingEvent = Schema.TaggedStruct("ThreadWaiting", {
  threadId: Schema.String,
  name: Schema.String,
  requestId: Schema.String,
})

export const ThreadAskedEvent = Schema.TaggedStruct("ThreadAsked", {
  threadId: Schema.String,
  name: Schema.String,
  requestId: Schema.String,
  questions: Schema.Array(AskedQuestion),
})

export const AgentReviewFinishedEvent = Schema.TaggedStruct("AgentReviewFinished", {
  pullRequest: PullRequestRef,
  writtenAt: Schema.DateTimeUtcFromString,
})

export const AgentReviewFailedEvent = Schema.TaggedStruct("AgentReviewFailed", {
  pullRequest: PullRequestRef,
  reason: Schema.String,
})

export const ScheduleDueEvent = Schema.TaggedStruct("ScheduleDue", {
  dueAt: Schema.DateTimeUtcFromString,
  late: Schema.Boolean,
})

export const Event = Schema.Union([
  ChecksFailedEvent,
  ChecksPassedEvent,
  ReviewFeedbackEvent,
  UserCommentEvent,
  ChangesRequestedEvent,
  MergeConflictEvent,
  MergeConflictClearedEvent,
  PullRequestMergedEvent,
  PullRequestClosedEvent,
  ThreadFinishedEvent,
  ThreadFailedEvent,
  ThreadWaitingEvent,
  ThreadAskedEvent,
  ThreadPullRequestMergedEvent,
  ThreadPullRequestClosedEvent,
  AgentReviewFinishedEvent,
  AgentReviewFailedEvent,
  ScheduleDueEvent,
])

export type Event = typeof Event.Type

export type EventKind = Event["_tag"]

export type PullRequestEvent = Extract<Event, { readonly _tag: typeof PullRequestEventKind.Type }>

export const PullRequestEventKind = Schema.Literals([
  "ChecksFailed",
  "ChecksPassed",
  "ReviewFeedback",
  "UserComment",
  "ChangesRequested",
  "MergeConflict",
  "MergeConflictCleared",
  "PullRequestMerged",
  "PullRequestClosed",
] satisfies ReadonlyArray<EventKind>)

export const threadEventKinds = [
  "ThreadFinished",
  "ThreadFailed",
  "ThreadAsked",
  "ThreadWaiting",
  "ThreadPullRequestMerged",
  "ThreadPullRequestClosed",
] as const satisfies ReadonlyArray<EventKind>

export const scheduleEventKinds = ["ScheduleDue"] as const satisfies ReadonlyArray<EventKind>

export const EventKind = Schema.Literals([
  ...PullRequestEventKind.literals,
  ...threadEventKinds,
  "AgentReviewFinished",
  "AgentReviewFailed",
  ...scheduleEventKinds,
] satisfies ReadonlyArray<EventKind>)

export const eventKindWords: Record<EventKind, string> = {
  ChecksFailed: "failing checks",
  ChecksPassed: "checks pass on the current head",
  ReviewFeedback: "review feedback",
  UserComment: "user comments",
  ChangesRequested: "changes requested",
  MergeConflict: "a merge conflict",
  MergeConflictCleared: "a merge conflict cleared",
  PullRequestMerged: "merged",
  PullRequestClosed: "closed",
  ThreadFinished: "finished",
  ThreadFailed: "failed",
  ThreadAsked: "asks a Question",
  ThreadWaiting: "waiting on a Permission request",
  ThreadPullRequestMerged: "its PR merged",
  ThreadPullRequestClosed: "its PR closed",
  AgentReviewFinished: "written",
  AgentReviewFailed: "failed",
  ScheduleDue: "due",
}

export const finalEventKinds: ReadonlySet<EventKind> = new Set([
  "PullRequestMerged",
  "PullRequestClosed",
])

export const userEventKinds: ReadonlySet<EventKind> = new Set(["UserComment"])

export class LoggedEvent extends Schema.Class<LoggedEvent>("LoggedEvent")({
  id: Schema.Int,
  source: EventSource,
  occurredAt: Schema.DateTimeUtcFromString,
  event: Event,
}) {}

export class EventPage extends Schema.Class<EventPage>("EventPage")({
  events: Schema.Array(LoggedEvent),
  hasMore: Schema.Boolean,
}) {}
