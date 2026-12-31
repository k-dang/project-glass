import { Context } from "effect"
import { McpSchema } from "effect/ai"
import { PI_CLIENT_NAME } from "../agentHost/piGlassTools"

export const RELAY_CLIENT_NAME = "glass-agent-host"

const agentsGlassRuns = new Set([RELAY_CLIENT_NAME, PI_CLIENT_NAME])

export const forThreadsAndTheGlobalChat = Context.make(
  McpSchema.EnabledWhen,
  ({ clientInfo }) => clientInfo !== undefined && agentsGlassRuns.has(clientInfo.name),
)

export const forThreads = Context.make(
  McpSchema.EnabledWhen,
  ({ clientInfo }) => clientInfo?.name === RELAY_CLIENT_NAME,
)

export const LeadsOnly = Context.Reference<boolean>("@glass/server/LeadsOnly", {
  defaultValue: () => false,
})

export const forLeads = Context.merge(forThreads, Context.make(LeadsOnly, true))

export const forLeadsAndTheGlobalChat = Context.merge(
  forThreadsAndTheGlobalChat,
  Context.make(LeadsOnly, true),
)

export const forTheGlobalChat = Context.make(
  McpSchema.EnabledWhen,
  ({ clientInfo }) => clientInfo?.name === PI_CLIENT_NAME,
)

export const forOutsideAgents = Context.make(
  McpSchema.EnabledWhen,
  ({ clientInfo }) => clientInfo === undefined || !agentsGlassRuns.has(clientInfo.name),
)

export const forEveryoneButThreads = Context.make(
  McpSchema.EnabledWhen,
  ({ clientInfo }) => clientInfo?.name !== RELAY_CLIENT_NAME,
)
