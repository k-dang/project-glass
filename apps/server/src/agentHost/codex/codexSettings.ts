import {
  type AgentCommand,
  type AgentModel,
  mayReferenceSkills,
  type ModelChoice,
  type PermissionMode,
} from "@glass/contracts"
import { type Prompt, promptText } from "../../prompt"
import { namedSkills } from "../skillReferences"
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
  [...offeredSkills(listed).values()].map(({ name, description }) => ({
    name,
    description,
    skill: name,
  }))

const COMMAND = /^\/(\S+)/

export const mayNameSkills = (prompt: Prompt) =>
  COMMAND.test(promptText(prompt)) || mayReferenceSkills(prompt.written)

export const skillInput = (prompt: Prompt, listed: RequestResult<"skills/list">) => {
  const offered = offeredSkills(listed)
  const text = promptText(prompt)
  const command = offered.get(COMMAND.exec(text)?.[1] ?? "")
  const named = new Set([command, ...namedSkills(prompt.written, [...offered.values()])])

  return {
    text: command === undefined ? text : `$${text.slice(1)}`,
    skills: [...offered.values()].flatMap((skill) =>
      named.has(skill) ? [{ name: skill.name, path: skill.path }] : [],
    ),
  }
}
