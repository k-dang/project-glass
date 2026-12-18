import { SettingsManager } from "@earendil-works/pi-coding-agent"
import { Schema } from "effect"
import { piModelId } from "../piModelId"
import type { PiModel } from "./piRpc"

const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const

export const supportedThinkingLevels = (model: PiModel) => {
  if (!model.reasoning) return []

  return levels.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level]

    if (mapped === null) return false

    if (level === "xhigh" || level === "max") return mapped !== undefined

    return true
  })
}

const Level = Schema.Literals(levels)

const EffortSettings = Schema.Struct({
  defaultThinkingLevel: Schema.optional(Level),
  modelThinkingLevels: Schema.optional(Schema.Record(Schema.String, Level)),
})

export const decodeEffortSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(EffortSettings),
)

export const userEffortSettings = (folder: string): typeof EffortSettings.Type => {
  const settings = SettingsManager.create(folder, undefined, { projectTrusted: false })

  return {
    defaultThinkingLevel: settings.getDefaultThinkingLevel(),
    modelThinkingLevels: settings.getAllModelThinkingLevels(),
  }
}

export const freshThinkingLevel = (
  settings: typeof EffortSettings.Type,
  model: Pick<PiModel, "provider" | "id">,
) => settings.modelThinkingLevels?.[piModelId(model)] ?? settings.defaultThinkingLevel ?? "medium"
