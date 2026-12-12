import { agentHarnesses } from "@glass/plugin"
import { Schema } from "effect"

export const AgentHarness = Schema.Literals(agentHarnesses)

export type AgentHarness = typeof AgentHarness.Type

export const PermissionMode = Schema.Literals([
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
])

export type PermissionMode = typeof PermissionMode.Type

export const defaultPermissionMode: PermissionMode = "auto"

interface HarnessDefinition {
  readonly name: string
  readonly permissionModes: ReadonlyArray<PermissionMode>
}

export const harnessDefinitions: Record<AgentHarness, HarnessDefinition> = {
  "claude-code": { name: "Claude Code", permissionModes: PermissionMode.literals },
  pi: { name: "pi", permissionModes: [] },
}
