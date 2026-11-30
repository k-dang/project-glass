import { Match, Predicate, Schema } from "effect"
import { CheckIn } from "./checkIn"
import { OutsideAgentRequest } from "./outsideAgent"
import { Thread, PermissionRequestPart, QuestionPart, TurnEnd } from "./thread"
import { Check } from "./pullRequest"
import { PullRequestSummary } from "./pullRequestList"

const WaitingRequestParts = Schema.NonEmptyArray(
  Schema.Union([PermissionRequestPart, QuestionPart]),
)

export const WaitingRequests = Schema.TaggedStruct("WaitingRequests", {
  requests: WaitingRequestParts,
})

export const TurnFinished = Schema.TaggedStruct("TurnFinished", { ended: TurnEnd })

export const TurnSeen = Schema.Struct({
  threadId: Schema.String,
  endedAt: Schema.DateTimeUtcFromString,
})

export type TurnSeen = typeof TurnSeen.Type

export const UnseenTurn = Schema.Struct({ threadId: Schema.String, ended: TurnEnd })

export type UnseenTurn = typeof UnseenTurn.Type

const ThreadReason = Schema.Union([WaitingRequests, TurnFinished])

type ThreadReason = typeof ThreadReason.Type

export const AgentReviewFinished = Schema.TaggedStruct("AgentReviewFinished", {
  writtenAt: Schema.DateTimeUtcFromString,
  opening: Schema.String,
})

export const ChangesRequested = Schema.TaggedStruct("ChangesRequested", {})

export const ChecksFailing = Schema.TaggedStruct("ChecksFailing", {
  failing: Schema.Array(Check),
})

export const AwaitingReply = Schema.TaggedStruct("AwaitingReply", { reviewThreads: Schema.Int })

export const ReadyToMerge = Schema.TaggedStruct("ReadyToMerge", {})

export const PullRequestReason = Schema.Union([
  AgentReviewFinished,
  ChangesRequested,
  ChecksFailing,
  AwaitingReply,
  ReadyToMerge,
])

export type PullRequestReason = typeof PullRequestReason.Type

export const InboxThread = Schema.TaggedStruct("Thread", {
  thread: Thread,
  reasons: Schema.NonEmptyArray(ThreadReason),
  since: Schema.DateTimeUtcFromString,
})

export type InboxThread = typeof InboxThread.Type

export const TriedThread = Schema.Struct({ threadId: Schema.String, name: Schema.String })

export type TriedThread = typeof TriedThread.Type

export const InboxPullRequest = Schema.TaggedStruct("PullRequest", {
  pullRequest: PullRequestSummary,
  reasons: Schema.NonEmptyArray(PullRequestReason),
  triedBy: Schema.Array(TriedThread),
  since: Schema.DateTimeUtcFromString,
})

export type InboxPullRequest = typeof InboxPullRequest.Type

export const OutsideQuestion = Schema.TaggedStruct("OutsideQuestion", {
  id: Schema.String,
  question: Schema.String,
  choices: Schema.Array(Schema.String),
  askedBy: Schema.String,
  since: Schema.DateTimeUtcFromString,
})

export type OutsideQuestion = typeof OutsideQuestion.Type

export const InboxGlobalChat = Schema.TaggedStruct("GlobalChat", {
  requests: WaitingRequestParts,
  since: Schema.DateTimeUtcFromString,
})

export type InboxGlobalChat = typeof InboxGlobalChat.Type

export const OutsideChoice = Schema.TaggedStruct("Choice", {
  choice: Schema.String,
})

export const OutsideText = Schema.TaggedStruct("Text", {
  text: Schema.Trimmed.check(Schema.isNonEmpty()),
})

export const OutsideQuestionAnswer = Schema.Union([OutsideChoice, OutsideText])

export type OutsideQuestionAnswer = typeof OutsideQuestionAnswer.Type

export class OutsideQuestionNotWaiting extends Schema.TaggedError<OutsideQuestionNotWaiting>()(
  "OutsideQuestionNotWaiting",
  {},
) {}

export const AskUserAnswered = Schema.TaggedStruct("Answered", {
  answer: Schema.String,
  by: Schema.Literals(["choice", "text"]),
})

export const AskUserTimedOut = Schema.TaggedStruct("TimedOut", {})

export const AskUserCancelled = Schema.TaggedStruct("Cancelled", {})

export const AskUserResult = Schema.Union([AskUserAnswered, AskUserTimedOut, AskUserCancelled])

export type AskUserResult = typeof AskUserResult.Type

export const InboxItem = Schema.Union([
  InboxThread,
  InboxPullRequest,
  OutsideQuestion,
  CheckIn,
  OutsideAgentRequest,
  InboxGlobalChat,
])

export type InboxItem = typeof InboxItem.Type

export const InboxItems = Schema.Array(InboxItem)

export type InboxItems = typeof InboxItems.Type

export const inboxGroups = ["stopped", "reviews", "mine", "finished"] as const

export type InboxGroup = (typeof inboxGroups)[number]

export const inboxGroupOf = (item: InboxItem): InboxGroup =>
  Match.valueTags(item, {
    OutsideQuestion: () => "stopped" as const,
    CheckIn: () => "stopped" as const,
    OutsideAgentRequest: () => "stopped" as const,
    GlobalChat: () => "stopped" as const,
    Thread: ({ reasons }) =>
      reasons.some(Predicate.isTagged("WaitingRequests"))
        ? ("stopped" as const)
        : ("finished" as const),
    PullRequest: ({ reasons }) =>
      reasons.some(Predicate.isTagged("AgentReviewFinished"))
        ? ("reviews" as const)
        : ("mine" as const),
  })
