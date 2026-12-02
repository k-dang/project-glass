import { Schema } from "effect"

export const AskedQuestion = Schema.Struct({
  header: Schema.NullOr(Schema.String),
  question: Schema.String,
  detail: Schema.NullOr(Schema.String),
  options: Schema.Array(
    Schema.Struct({ label: Schema.String, description: Schema.NullOr(Schema.String) }),
  ),
  multiSelect: Schema.Boolean,
  freeText: Schema.Boolean,
})

export type AskedQuestion = typeof AskedQuestion.Type

export const QuestionReply = Schema.Struct({
  chosen: Schema.Array(Schema.String),
  text: Schema.NullOr(Schema.String),
})

export type QuestionReply = typeof QuestionReply.Type
