import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { AgentModels, defaultHarnessSettings } from "@glass/contracts"
import { Config, Effect, Layer } from "effect"
import { writeFileSync } from "node:fs"
import { Changes } from "../src/Changes"
import { serveAgentHost } from "../src/agentHost/serve"
import { hostPidPath } from "./agentHostProcesses"
import { scriptedAdapter } from "./scriptedAdapter"
import { syntheticBranch } from "./syntheticCheckout"

const hostRecord = process.env["GLASS_HOST_RECORD"]

if (hostRecord !== undefined) writeFileSync(hostPidPath(hostRecord), String(process.pid))

const harnesses = Config.String("GLASS_SCRIPTED_GATES").pipe(
  Effect.map((gates) => {
    const claude = scriptedAdapter(gates, "claude-code")

    const claudeCode = {
      ...claude,
      models: claude.models.pipe(
        Effect.map(
          ({ models }) =>
            new AgentModels({
              defaultModel: { id: "default", name: "Scripted default", efforts: ["high"] },
              models,
            }),
        ),
      ),
    }

    return {
      "claude-code": claudeCode,
      pi: scriptedAdapter(gates, "pi"),
      codex: scriptedAdapter(gates, "codex"),
    }
  }),
)

const changes = Layer.effect(
  Changes,
  Effect.map(Changes, (git) =>
    Changes.of({
      ...git,
      readBranch: (folder) => {
        const branch = syntheticBranch(folder)

        return branch === undefined ? git.readBranch(folder) : Effect.succeed(branch)
      },
      branch: (folder) => {
        const branch = syntheticBranch(folder)

        return branch === undefined ? git.branch(folder) : Effect.succeed(branch.branch)
      },
      uncommitted: (folder) =>
        syntheticBranch(folder) === undefined ? git.uncommitted(folder) : Effect.succeed(false),
    }),
  ),
).pipe(Layer.provide(Changes.layer))

serveAgentHost(
  Effect.succeed(defaultHarnessSettings),
  () => harnesses.pipe(Effect.orDie),
  changes,
).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
