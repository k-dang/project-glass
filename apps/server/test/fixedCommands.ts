import { Effect } from "effect"
import { AgentCommands } from "../src/SettingsStore"
import type { Commands } from "./agentCommands"

export const fixedCommands = (commands: Commands) =>
  AgentCommands.of({
    setting: (harness) => Effect.succeed({ enabled: true, command: commands[harness] }),
  })
