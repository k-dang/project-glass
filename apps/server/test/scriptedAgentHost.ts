import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { defaultHarnessSettings } from "@glass/contracts"
import { Config, Effect, Layer } from "effect"
import { writeFileSync } from "node:fs"
import { Changes } from "../src/Changes"
import { serveAgentHost } from "../src/agentHost/serve"
import { hostPidPath } from "./agentHostProcesses"
import { scriptedAdapter } from "./scriptedAdapter"
import { syntheticBranch, syntheticHead } from "./syntheticCheckout"

const hostRecord = process.env["GLASS_HOST_RECORD"]

if (hostRecord !== undefined) writeFileSync(hostPidPath(hostRecord), String(process.pid))

const harnesses = Config.String("GLASS_SCRIPTED_GATES").pipe(
  Effect.map((gates) => {
    const adapter = scriptedAdapter(gates)

    return { "claude-code": adapter, pi: adapter, codex: adapter }
  }),
)

const changes =
  process.env["GLASS_SCRIPTED_SYNTHETIC_GIT"] === "1"
    ? Layer.mock(Changes)({
        readBranch: (folder) =>
          Effect.sync(() => ({
            branch: syntheticBranch(folder),
            commit: syntheticHead,
            changed: false,
          })),
        branch: (folder) => Effect.sync(() => syntheticBranch(folder)),
        uncommitted: () => Effect.succeed(false),
      })
    : Changes.layer

serveAgentHost(
  Effect.succeed(defaultHarnessSettings),
  () => harnesses.pipe(Effect.orDie),
  changes,
).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
