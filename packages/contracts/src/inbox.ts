import { Schema } from "effect"
import { CheckIn } from "./checkIn"
import { OutsideAgentRequest } from "./outsideAgent"
import { Image } from "./thread"

export const InputType = Schema.Literals(["question", "approval", "review", "action"])

export type InputType = typeof InputType.Type

const InputAttachmentName = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200))

export const InputAttachment = Schema.Union([
  Schema.Struct({
    name: InputAttachmentName,
    markdown: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(100_000)),
  }),
  Schema.Struct({ name: InputAttachmentName, ...Image.fields }),
])

export type InputAttachment = typeof InputAttachment.Type

export const InputPending = Schema.TaggedStruct("Pending", { requestId: Schema.String })

export type InputPending = typeof InputPending.Type

export const InputRequest = Schema.Struct({ type: InputType, blocking: Schema.Boolean })

export const AgentInput = Schema.TaggedStruct("AgentInput", {
  id: Schema.String,
  ...InputRequest.fields,
  title: Schema.String,
  message: Schema.NullOr(Schema.String),
  attachments: Schema.Array(Schema.Struct({ name: InputAttachmentName })),
  choices: Schema.Array(Schema.String),
  askedBy: Schema.String,
  since: Schema.DateTimeUtcFromString,
})

export type AgentInput = typeof AgentInput.Type

export const InputChoice = Schema.TaggedStruct("Choice", {
  choice: Schema.String,
  context: Schema.optionalKey(Schema.Trimmed.check(Schema.isNonEmpty())),
})

export const InputText = Schema.TaggedStruct("Text", {
  text: Schema.Trimmed.check(Schema.isNonEmpty()),
})

export const AgentInputAnswer = Schema.Union([InputChoice, InputText])

export type AgentInputAnswer = typeof AgentInputAnswer.Type

export class AgentInputNotWaiting extends Schema.TaggedError<AgentInputNotWaiting>()(
  "AgentInputNotWaiting",
  {},
) {}

export const InputAnswered = Schema.TaggedStruct("Answered", {
  answer: Schema.String,
  context: Schema.optionalKey(Schema.String),
  by: Schema.Literals(["choice", "text"]),
})

export const InputTimedOut = Schema.TaggedStruct("TimedOut", {})

export const InputCancelled = Schema.TaggedStruct("Cancelled", {})

export const InputResult = Schema.Union([InputAnswered, InputTimedOut, InputCancelled])

export type InputResult = typeof InputResult.Type

export const InboxItem = Schema.Union([AgentInput, CheckIn, OutsideAgentRequest])

export type InboxItem = typeof InboxItem.Type

export const InboxItems = Schema.Array(InboxItem)

export type InboxItems = typeof InboxItems.Type
