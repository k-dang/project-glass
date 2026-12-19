import * as NodeServices from "@effect/platform-node/NodeServices"
import { type AgentHarness, defaultHarnessSettings, type HarnessSettings } from "@glass/contracts"
import { Config, Effect } from "effect"
import { FetchHttpClient } from "effect/http"
import { claudeAdapter } from "./agentHost/claudeAdapter"
import { codexAdapter } from "./agentHost/codex/codexAdapter"
import { piAdapter } from "./agentHost/piAdapter"
import { hostLog } from "./agentHost/hostLog"
import { serveAgentHost } from "./agentHost/serve"
import { takeGlassVariables } from "./glassVariables"
import { runMain } from "./wideEvents"

const commandFrom = (variable: string, harness: AgentHarness) =>
  Config.String(variable).pipe(
    Config.withDefault(defaultHarnessSettings[harness].command),
    Config.map((command) => ({ enabled: true, command })),
  )

const starting = Config.all({
  "claude-code": commandFrom("GLASS_CLAUDE_COMMAND", "claude-code"),
  pi: commandFrom("GLASS_PI_COMMAND", "pi"),
  codex: Config.succeed(defaultHarnessSettings.codex),
})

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
  runMain("agent-host", FetchHttpClient.layer, hostLog(process.argv.slice(2))),
)
