import { type AgentModels, type ModelChoice, ThreadError } from "@glass/contracts"
import { Effect } from "effect"

export const offeredModel = Effect.fnUntraced(function* (
  { defaultModel, models }: AgentModels,
  { model, effort }: ModelChoice,
) {
  const asDefault = model === null || model === defaultModel?.id
  const chosen = asDefault ? defaultModel : models.find(({ id }) => id === model)

  if (!asDefault && chosen === undefined)
    yield* new ThreadError({ message: `That place has no model "${model}".` })

  if (effort !== null && !chosen?.efforts.includes(effort))
    yield* new ThreadError({ message: `That model has no Effort "${effort}".` })

  return asDefault ? null : model
})
