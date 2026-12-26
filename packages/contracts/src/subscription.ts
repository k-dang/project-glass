import { Match, Predicate, Schema } from "effect"
import { EventKind, EventSource, type PullRequestEventKind } from "./event"
import { PullRequestRef, referenceKey } from "./pullRequest"

export const defaultSubscriptionKinds: ReadonlyArray<typeof PullRequestEventKind.Type> = [
  "ChecksFailed",
  "ReviewFeedback",
  "UserComment",
  "ChangesRequested",
  "MergeConflict",
]

export const PullRequestSubject = Schema.TaggedStruct("PullRequest", {
  pullRequest: PullRequestRef,
})

export const ChecksWaitSubject = Schema.TaggedStruct("ChecksWait", {
  id: Schema.String,
  pullRequest: PullRequestRef,
  head: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/i)),
  deadline: Schema.DateTimeUtcFromString,
})

export type ChecksWaitSubject = typeof ChecksWaitSubject.Type

export const ThreadSubject = Schema.TaggedStruct("Thread", { threadId: Schema.String })

export const AgentReviewSubject = Schema.TaggedStruct("AgentReview", {
  pullRequest: PullRequestRef,
})

export const OnceSchedule = Schema.TaggedStruct("Once", { at: Schema.DateTimeUtcFromString })

export const EverySchedule = Schema.TaggedStruct("Every", { interval: Schema.DurationFromMillis })

export const CronSchedule = Schema.TaggedStruct("Cron", { line: Schema.String })

export const ScheduleWhen = Schema.Union([OnceSchedule, EverySchedule, CronSchedule])

export type ScheduleWhen = typeof ScheduleWhen.Type

export type RepeatingSchedule = Exclude<ScheduleWhen, { readonly _tag: "Once" }>

export const ScheduleSubject = Schema.TaggedStruct("Schedule", {
  id: Schema.String,
  when: ScheduleWhen,
})

export type ScheduleSubject = typeof ScheduleSubject.Type

export const StartedWorkSubject = Schema.Union([ThreadSubject, AgentReviewSubject])

export type StartedWorkSubject = typeof StartedWorkSubject.Type

export const SubscriptionSubject = Schema.Union([
  PullRequestSubject,
  ChecksWaitSubject,
  ThreadSubject,
  AgentReviewSubject,
  ScheduleSubject,
])

export type SubscriptionSubject = typeof SubscriptionSubject.Type

export const isSchedule = (subject: SubscriptionSubject): subject is ScheduleSubject =>
  Predicate.isTagged(subject, "Schedule")

export const isRepeating = (when: ScheduleWhen): when is RepeatingSchedule =>
  !Predicate.isTagged(when, "Once")

export const subjectSource = (subject: SubscriptionSubject): EventSource =>
  Match.valueTags(subject, {
    PullRequest: () => "github" as const,
    ChecksWait: () => "github" as const,
    Thread: () => "glass" as const,
    AgentReview: () => "glass" as const,
    Schedule: () => "clock" as const,
  })

export const subjectKey = (subject: SubscriptionSubject) =>
  Match.valueTags(subject, {
    PullRequest: ({ pullRequest }) => referenceKey(pullRequest),
    Thread: ({ threadId }) => threadId,
    AgentReview: ({ pullRequest }) => referenceKey(pullRequest),
    Schedule: ({ id }) => id,
    ChecksWait: ({ id }) => id,
  })

export class Subscription extends Schema.Class<Subscription>("Subscription")({
  id: Schema.String,
  subscriber: Schema.String.annotate({ description: "The Thread or the Global chat it tells." }),
  source: EventSource,
  subject: SubscriptionSubject.annotate({ description: "What it is about." }),
  kinds: Schema.Array(EventKind),
  note: Schema.String,
  nextDue: Schema.optionalKey(Schema.DateTimeUtcFromString).annotate({
    description: "When a Schedule next comes due.",
  }),
}) {}

export const ThreadSubscriber = Schema.TaggedStruct("Thread", {
  id: Schema.String,
  name: Schema.String,
})

export const GlobalChatSubscriber = Schema.TaggedStruct("GlobalChat", { id: Schema.String })

export const ScheduleSubscriber = Schema.Union([ThreadSubscriber, GlobalChatSubscriber])

export type ScheduleSubscriber = typeof ScheduleSubscriber.Type

export class ListedSchedule extends Schema.Class<ListedSchedule>("ListedSchedule")({
  id: Schema.String,
  subscriber: ScheduleSubscriber,
  schedule: ScheduleSubject,
  note: Schema.String,
  nextDue: Schema.DateTimeUtcFromString,
}) {}
