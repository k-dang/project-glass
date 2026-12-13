import type { AgentCommand, AgentModel, ModelChoice, PermissionMode } from "@glass/contracts"
import type { Model, RequestResult, TurnStartParams } from "./protocol"

export interface CodexDefaults {
  readonly models: ReadonlyArray<Model>
  readonly model: string | null
  readonly effort: string | null
}

export const defaultsOf = (
  models: ReadonlyArray<Model>,
  config: RequestResult<"config/read">["config"],
): CodexDefaults => ({
  models,
  model: config.model ?? models.find(({ isDefault }) => isDefault)?.model ?? null,
  effort: config.model_reasoning_effort ?? null,
})

export const agentModel = (model: Model): AgentModel => ({
  id: model.model,
  name: model.displayName,
  efforts: model.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort),
})

export type TurnOverrides = Pick<
  TurnStartParams,
  "model" | "effort" | "approvalPolicy" | "approvalsReviewer" | "sandboxPolicy"
>

export const modelOverrides = (
  { model, effort }: ModelChoice,
  defaults: CodexDefaults,
): TurnOverrides | "model" | "effort" => {
  const chosen = model ?? defaults.model
  const known = defaults.models.find((offered) => offered.model === chosen)

  if (model !== null && known === undefined) return "model"

  if (
    effort !== null &&
    known !== undefined &&
    !known.supportedReasoningEfforts.some(({ reasoningEffort }) => reasoningEffort === effort)
  )
    return "effort"

  const sentEffort =
    effort ?? (model === null ? defaults.effort : null) ?? known?.defaultReasoningEffort ?? null

  return { model: chosen, effort: sentEffort }
}

// WARNING: Codex asks before every edit under untrusted, but a model told its sandbox is read-only refuses to try one, so default keeps the workspace writable.
const permissionModes: Record<PermissionMode, TurnOverrides> = {
  default: {
    approvalPolicy: "untrusted",
    approvalsReviewer: "user",
    sandboxPolicy: { type: "workspaceWrite" },
  },
  acceptEdits: {
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandboxPolicy: { type: "workspaceWrite" },
  },
  auto: {
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    sandboxPolicy: { type: "workspaceWrite" },
  },
  bypassPermissions: {
    approvalPolicy: "never",
    approvalsReviewer: "user",
    sandboxPolicy: { type: "dangerFullAccess" },
  },
}

export const permissionOverrides = (mode: PermissionMode | null): TurnOverrides =>
  mode === null ? {} : permissionModes[mode]

type ListedSkill = RequestResult<"skills/list">["data"][number]["skills"][number]

const offeredSkills = (listed: RequestResult<"skills/list">) => {
  const kept = new Map<string, ListedSkill>()

  for (const skill of listed.data[0]?.skills ?? [])
    if (skill.enabled && !kept.has(skill.name)) kept.set(skill.name, skill)

  return kept
}

export const skillCommands = (listed: RequestResult<"skills/list">): ReadonlyArray<AgentCommand> =>
  [...offeredSkills(listed).values()].map(({ name, description }) => ({ name, description }))

const COMMAND = /^\/(\S+)/

export const invokedSkill = (prompt: string) => COMMAND.exec(prompt)?.[1] ?? null

export const skillInput = (prompt: string, listed: RequestResult<"skills/list">) => {
  const name = invokedSkill(prompt)
  const skill = name === null ? undefined : offeredSkills(listed).get(name)

  return skill === undefined
    ? null
    : { text: `$${prompt.slice(1)}`, skill: { name: skill.name, path: skill.path } }
}
