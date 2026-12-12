import { type AgentRunnerIdentity, harnessDefinitions } from "@glass/contracts"

export const runnerLabel = ({ harness, model }: AgentRunnerIdentity) =>
  `${harnessDefinitions[harness].name} · ${model}`
