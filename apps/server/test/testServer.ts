import { ConfigProvider, Layer } from "effect"
import { AgentRunners } from "../src/agentRunners"
import { Checkouts } from "../src/Checkouts"
import { GlassMcpTools } from "../src/mcp/server"
import { serve } from "../src/server"
import { ServerConfig } from "../src/ServerConfig"
import { withCommands } from "./fixedSettings"

export const testConfig = (env: Readonly<Record<string, string>>) =>
  ServerConfig.layer.pipe(
    Layer.provideMerge(
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ GLASS_PORT: "0", ...env })),
    ),
  )

export const testServer = (
  agentRunners: Parameters<typeof serve>[0] = AgentRunners.layer.pipe(
    Layer.provide(withCommands({ "claude-code": "glass-missing-claude", pi: "glass-missing-pi" })),
  ),
  mcpTools: Parameters<typeof serve>[1] = GlassMcpTools,
  checkouts: Parameters<typeof serve>[2] = Checkouts.layer,
  git?: Parameters<typeof serve>[3],
) => serve(agentRunners, mcpTools, checkouts, git)
