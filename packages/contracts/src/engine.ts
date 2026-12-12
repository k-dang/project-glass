import { Schema } from "effect"
import { AgentHarness } from "./harness"

export const AgentRunnerIdentity = Schema.Struct({
  harness: AgentHarness,
  model: Schema.String,
})

export type AgentRunnerIdentity = typeof AgentRunnerIdentity.Type

const ModelSetting = Schema.Trimmed.check(Schema.isNonEmpty())

export const PiModel = Schema.Struct({ provider: ModelSetting, modelId: ModelSetting })

export type PiModel = typeof PiModel.Type

export const EngineModels = Schema.Struct({
  "claude-code": ModelSetting,
  pi: PiModel,
})

export type EngineModels = typeof EngineModels.Type

export const EngineSettings = Schema.Struct({ harness: AgentHarness, models: EngineModels })

export type EngineSettings = typeof EngineSettings.Type

const CLAUDE_PROVIDER = "anthropic/"

interface RunnerModel {
  readonly of: (models: EngineModels) => string
  readonly threadModel: (model: string) => string
}

const runnerModels: Record<AgentHarness, RunnerModel> = {
  "claude-code": {
    of: (models) => `${CLAUDE_PROVIDER}${models["claude-code"]}`,
    threadModel: (model) =>
      model.startsWith(CLAUDE_PROVIDER) ? model.slice(CLAUDE_PROVIDER.length) : model,
  },
  pi: {
    of: ({ pi }) => `${pi.provider}/${pi.modelId}`,
    threadModel: (model) => model,
  },
}

export const runnerIdentity = ({ harness, models }: EngineSettings): AgentRunnerIdentity => ({
  harness,
  model: runnerModels[harness].of(models),
})

export const threadModelOf = ({ harness, model }: AgentRunnerIdentity) =>
  runnerModels[harness].threadModel(model)

export const EngineFeature = Schema.Literals(["tours", "agentReviews"])

export type EngineFeature = typeof EngineFeature.Type
