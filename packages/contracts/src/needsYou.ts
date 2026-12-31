import { Schema } from "effect"
import { LeadQuestion } from "./leadQuestion"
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

export const LeadOf = Schema.Struct({ id: Schema.String, name: Schema.String })

export type LeadOf = typeof LeadOf.Type

export const NeedsYouLeadQuestion = Schema.TaggedStruct("LeadQuestion", {
  lead: LeadOf,
  id: Schema.String,
  name: Schema.String,
  question: LeadQuestion,
})

export type NeedsYouLeadQuestion = typeof NeedsYouLeadQuestion.Type

export const NeedsYouGlobalChat = Schema.TaggedStruct("GlobalChat", {})

export const NeedsYouItem = Schema.Union([NeedsYouThread, NeedsYouLeadQuestion, NeedsYouGlobalChat])

export type NeedsYouItem = typeof NeedsYouItem.Type

export const NeedsYouItems = Schema.Array(NeedsYouItem)

export type NeedsYouItems = typeof NeedsYouItems.Type
