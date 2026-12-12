import * as NodeServices from "@effect/platform-node/NodeServices"
import { type AgentHarness, defaultHarnessSettings, type HarnessSettings } from "@glass/contracts"
import { Config, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { claudeAdapter } from "./agentHost/claudeAdapter"
import { piAdapter } from "./agentHost/piAdapter"
import { serveAgentHost } from "./agentHost/serve"
import { takeGlassVariables } from "./glassVariables"
import { jsonLogsToStdoutAndOtlp, runMain } from "./wideEvents"

const startingCommand = (harness: AgentHarness, variable: string) =>
  Config.String(variable).pipe(
    Config.withDefault(defaultHarnessSettings[harness].command),
    Config.map((command) => ({ enabled: true, command })),
  )

const starting = Config.all({
  "claude-code": startingCommand("claude-code", "GLASS_CLAUDE_COMMAND"),
  pi: startingCommand("pi", "GLASS_PI_COMMAND"),
})

const harnesses = (settings: HarnessSettings) =>
  piAdapter(settings.pi.command).pipe(
    Effect.map((pi) => ({ "claude-code": claudeAdapter(settings["claude-code"].command), pi })),
  )

serveAgentHost(starting, harnesses).pipe(
  Effect.scoped,
  Effect.provide([NodeServices.layer, takeGlassVariables()]),
  runMain(jsonLogsToStdoutAndOtlp("agent-host").pipe(Layer.provide(FetchHttpClient.layer))),
)
