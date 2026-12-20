import { type AgentModels, type ModelChoice, ThreadError } from "@glass/contracts"
import { Effect } from "effect"

export const modelFor = ({ defaultModel, models }: AgentModels, model: string | null) =>
  model === null || model === defaultModel?.id
    ? defaultModel
    : models.find(({ id }) => id === model)

export const offeredModel = Effect.fnUntraced(function* (
  listed: AgentModels,
  { model, effort }: ModelChoice,
) {
  const asDefault = model === null || model === listed.defaultModel?.id
  const chosen = modelFor(listed, model)

  if (!asDefault && chosen === undefined)
    yield* new ThreadError({ message: `That place has no model "${model}".` })

  if (effort !== null && !chosen?.efforts.includes(effort))
    yield* new ThreadError({ message: `That model has no Effort "${effort}".` })

  return asDefault ? null : model
})
