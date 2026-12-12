import { type EngineSettings, harnessDefinitions } from "@glass/contracts"

export const runnerLabel = ({ harness, model }: EngineSettings) =>
  `${harnessDefinitions[harness].name} · ${model ?? "Default model"}`
