import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { defaultHarnessSettings } from "@glass/contracts"
import { Config, Effect } from "effect"
import { writeFileSync } from "node:fs"
import { serveAgentHost } from "../src/agentHost/serve"
import { hostPidPath } from "./agentHostProcesses"
import { scriptedAdapter } from "./scriptedAdapter"

const hostRecord = process.env["GLASS_HOST_RECORD"]

if (hostRecord !== undefined) writeFileSync(hostPidPath(hostRecord), String(process.pid))

const harnesses = Config.String("GLASS_SCRIPTED_GATES").pipe(
  Effect.map((gates) => {
    const adapter = scriptedAdapter(gates)

    return { "claude-code": adapter, pi: adapter, codex: adapter }
  }),
)

serveAgentHost(Effect.succeed(defaultHarnessSettings), () => harnesses.pipe(Effect.orDie)).pipe(
  Effect.scoped,
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
)
