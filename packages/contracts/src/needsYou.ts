import { Schema } from "effect"
import { IssueNeedsYou, IssueTitle } from "./issue"
import { PermissionRequestPart, QuestionPart, Thread } from "./thread"

export const TurnSeen = Schema.Struct({
  threadId: Schema.String,
  endedAt: Schema.DateTimeUtcFromString,
})

export type TurnSeen = typeof TurnSeen.Type

export const NeedsYouThread = Schema.TaggedStruct("Thread", {
  thread: Thread,
  requests: Schema.Array(Schema.Union([PermissionRequestPart, QuestionPart])),
  since: Schema.DateTimeUtcFromString,
})

export type NeedsYouThread = typeof NeedsYouThread.Type

export const IssueLead = Schema.Struct({ id: Schema.String, name: Schema.String })

export type IssueLead = typeof IssueLead.Type

export const IssueStalled = Schema.TaggedStruct("Stalled", {})

export const IssueReason = Schema.Union([IssueNeedsYou, IssueStalled])

export type IssueReason = typeof IssueReason.Type

export const NeedsYouIssue = Schema.TaggedStruct("Issue", {
  lead: IssueLead,
  number: Schema.Int,
  title: IssueTitle,
  reason: IssueReason,
  since: Schema.DateTimeUtcFromString,
})

export type NeedsYouIssue = typeof NeedsYouIssue.Type

export const NeedsYouGlobalChat = Schema.TaggedStruct("GlobalChat", {})

export const NeedsYouItem = Schema.Union([NeedsYouThread, NeedsYouIssue, NeedsYouGlobalChat])

export type NeedsYouItem = typeof NeedsYouItem.Type

export const NeedsYouItems = Schema.Array(NeedsYouItem)

export type NeedsYouItems = typeof NeedsYouItems.Type
