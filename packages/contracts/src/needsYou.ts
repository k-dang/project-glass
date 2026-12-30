import { Schema } from "effect"
import { LeadThreadNeedsYou } from "./leadThread"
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

export const LeadThreadStalled = Schema.TaggedStruct("Stalled", {})

export const LeadThreadReason = Schema.Union([LeadThreadNeedsYou, LeadThreadStalled])

export type LeadThreadReason = typeof LeadThreadReason.Type

export const NeedsYouLeadThread = Schema.TaggedStruct("LeadThread", {
  lead: LeadOf,
  id: Schema.String,
  name: Schema.String,
  started: Schema.Boolean,
  reason: LeadThreadReason,
  since: Schema.DateTimeUtcFromString,
})

export type NeedsYouLeadThread = typeof NeedsYouLeadThread.Type

export const NeedsYouGlobalChat = Schema.TaggedStruct("GlobalChat", {})

export const NeedsYouItem = Schema.Union([NeedsYouThread, NeedsYouLeadThread, NeedsYouGlobalChat])

export type NeedsYouItem = typeof NeedsYouItem.Type

export const NeedsYouItems = Schema.Array(NeedsYouItem)

export type NeedsYouItems = typeof NeedsYouItems.Type
