import { Schema } from "effect"
import { IssueReview } from "./issue"
import { LoggedEvent } from "./event"
import { SubscriptionSubject } from "./subscription"

export const UpdatedSubscription = Schema.Struct({
  subscriptionId: Schema.String,
  subject: SubscriptionSubject,
  note: Schema.String,
  events: Schema.NonEmptyArray(LoggedEvent),
})

export type UpdatedSubscription = typeof UpdatedSubscription.Type

export const CutOffMessage = Schema.Struct({
  text: Schema.String,
  sender: Schema.NullOr(Schema.String),
})

export type CutOffMessage = typeof CutOffMessage.Type

export const CutOffWork = Schema.Struct({
  inARow: Schema.Int,
  messages: Schema.Array(CutOffMessage),
})

export type CutOffWork = typeof CutOffWork.Type

export const Update = Schema.TaggedStruct("Update", {
  subscriptions: Schema.Array(UpdatedSubscription),
  mergeReviews: Schema.optionalKey(
    Schema.NonEmptyArray(Schema.Struct({ number: Schema.Int, ...IssueReview.fields })),
  ),
  cutOff: Schema.optionalKey(CutOffWork),
})

export type Update = typeof Update.Type
