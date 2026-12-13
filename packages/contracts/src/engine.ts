import { Schema } from "effect"
import type { AgentHarness } from "./harness"
import { ModelChoice } from "./thread"

export const EngineHarness = Schema.Literals([
  "claude-code",
  "pi",
] as const satisfies ReadonlyArray<AgentHarness>)

export type EngineHarness = typeof EngineHarness.Type

export const EngineSettings = Schema.Struct({ harness: EngineHarness, ...ModelChoice.fields })

export type EngineSettings = typeof EngineSettings.Type

export const EngineFeature = Schema.Literals(["tours", "agentReviews"])

export type EngineFeature = typeof EngineFeature.Type
