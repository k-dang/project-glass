import * as NodeServices from "@effect/platform-node/NodeServices"
import { type AgentHarness, defaultHarnessSettings, type HarnessSettings } from "@glass/contracts"
import { Config, Effect, Layer, Record as Records } from "effect"
import { FetchHttpClient } from "effect/http"
import { claudeAdapter } from "./agentHost/claudeAdapter"
import { codexAdapter } from "./agentHost/codex/codexAdapter"
import { piAdapter } from "./agentHost/piAdapter"
import { serveAgentHost } from "./agentHost/serve"
import { takeGlassVariables } from "./glassVariables"
import { jsonLogsToStdoutAndOtlp, runMain } from "./wideEvents"

const commandVariables: Record<AgentHarness, string> = {
  "claude-code": "GLASS_CLAUDE_COMMAND",
  pi: "GLASS_PI_COMMAND",
  codex: "GLASS_CODEX_COMMAND",
}

const starting = Config.all(
  Records.map(commandVariables, (variable, harness) =>
    Config.String(variable).pipe(
      Config.withDefault(defaultHarnessSettings[harness].command),
      Config.map((command) => ({ enabled: true, command })),
    ),
  ),
)

const harnesses = (settings: HarnessSettings) =>
  Effect.all(
    { pi: piAdapter(settings.pi.command), codex: codexAdapter(settings.codex.command) },
    { concurrency: 1 },
  ).pipe(
    Effect.map((started) => ({
      "claude-code": claudeAdapter(settings["claude-code"].command),
      ...started,
    })),
  )

serveAgentHost(starting, harnesses).pipe(
  Effect.scoped,
  Effect.provide([NodeServices.layer, takeGlassVariables()]),
  runMain(jsonLogsToStdoutAndOtlp("agent-host").pipe(Layer.provide(FetchHttpClient.layer))),
)
