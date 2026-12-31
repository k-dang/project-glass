import { Option, Schema } from "effect"
import { Decision } from "./decision"
import type { ToolCallPart } from "./thread"

export const LeadQuestion = Schema.Struct({
  decision: Decision,
  askedAt: Schema.DateTimeUtcFromString,
  planDoc: Schema.optionalKey(Schema.String),
  changed: Schema.optionalKey(Schema.Array(Schema.String)),
})

export type LeadQuestion = typeof LeadQuestion.Type

export const PRESENT_PLAN_TOOL = "present_plan"

export const PresentedPlan = Schema.Struct({
  threadId: Schema.String,
  asked: LeadQuestion,
})

export type PresentedPlan = typeof PresentedPlan.Type

const decodePresented = Schema.decodeUnknownOption(Schema.fromJsonString(PresentedPlan))

export const presentedPlanOf = (call: typeof ToolCallPart.Type): PresentedPlan | null =>
  call.name === PRESENT_PLAN_TOOL && call.status === "done"
    ? Option.getOrNull(decodePresented(call.output))
    : null
