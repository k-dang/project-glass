import { type AgentModels, type ModelChoice, ThreadError } from "@glass/contracts"
import { Effect } from "effect"

const offered = (ids: ReadonlyArray<string>) =>
  ids.length === 0 ? "It offers none to choose." : `Choose from: ${ids.join(", ")}.`

export const checkOffered = Effect.fnUntraced(function* (
  { defaultModel, models }: AgentModels,
  { model, effort }: ModelChoice,
) {
  const chosen =
    model === null || model === defaultModel?.id
      ? defaultModel
      : models.find(({ id }) => id === model)

  if (model !== null && !chosen)
    yield* new ThreadError({
      message: `That place has no model "${model}". ${offered(models.map(({ id }) => id))}`,
    })

  const efforts = chosen?.efforts ?? []

  if (effort !== null && !efforts.includes(effort))
    yield* new ThreadError({
      message: `That model has no Effort "${effort}". ${offered(efforts)}`,
    })

  return model === defaultModel?.id ? null : model
})
