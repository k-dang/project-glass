import { agentHarnesses } from "@glass/plugin"
import { Record as Records, Schema } from "effect"

export const AgentHarness = Schema.Literals(agentHarnesses)

export type AgentHarness = typeof AgentHarness.Type

export const PermissionMode = Schema.Literals([
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
])

export type PermissionMode = typeof PermissionMode.Type

interface HarnessDefinition {
  readonly name: string
  readonly command: string
  readonly permissionModes: ReadonlyArray<PermissionMode>
  readonly defaultPermissionMode: PermissionMode
}

export const harnessDefinitions: Record<AgentHarness, HarnessDefinition> = {
  "claude-code": {
    name: "Claude Code",
    command: "claude",
    permissionModes: PermissionMode.literals,
    defaultPermissionMode: "auto",
  },
  pi: {
    name: "pi",
    command: "pi",
    permissionModes: ["default", "acceptEdits", "bypassPermissions"],
    defaultPermissionMode: "bypassPermissions",
  },
  codex: {
    name: "Codex",
    command: "codex",
    permissionModes: PermissionMode.literals,
    defaultPermissionMode: "auto",
  },
}

export const HarnessSetting = Schema.Struct({ enabled: Schema.Boolean, command: Schema.String })

export type HarnessSetting = typeof HarnessSetting.Type

export const HarnessSettings = Schema.Record(AgentHarness, HarnessSetting)

export type HarnessSettings = typeof HarnessSettings.Type

export const defaultHarnessSettings: HarnessSettings = Records.map(
  harnessDefinitions,
  ({ command }) => ({ enabled: true, command }),
)
