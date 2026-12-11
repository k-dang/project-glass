import { ConfigProvider, Layer } from "effect"
import { AgentRunners } from "../src/agentRunners"
import { GlassMcpTools } from "../src/mcp/server"
import { serve } from "../src/server"
import { ServerConfig } from "../src/ServerConfig"
import { AgentCommands } from "../src/SettingsStore"

export const testConfig = (env: Readonly<Record<string, string>>) =>
  ServerConfig.layer.pipe(
    Layer.provideMerge(
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ GLASS_PORT: "0", ...env })),
    ),
  )

export const testServer = (
  agentRunners: Parameters<typeof serve>[0] = AgentRunners.layer,
  mcpTools: Parameters<typeof serve>[1] = GlassMcpTools,
) =>
  serve(
    agentRunners,
    mcpTools,
    Layer.succeed(AgentCommands, {
      claudeCommand: "glass-missing-claude",
      piCommand: "glass-missing-pi",
    }),
  )
