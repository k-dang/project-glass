import { Schema } from "effect"
import { AgentHarness } from "./harness"
import { ModelChoice } from "./thread"

export const EngineSettings = Schema.Struct({ harness: AgentHarness, ...ModelChoice.fields })

export type EngineSettings = typeof EngineSettings.Type

export const EngineFeature = Schema.Literals(["tours", "agentReviews"])

export type EngineFeature = typeof EngineFeature.Type
