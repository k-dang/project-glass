import type { CutOffWork, Turn, TurnEnd, Update } from "@glass/contracts"
import { Array as Arr, Predicate } from "effect"

const WAKES_AT_MOST = 3

interface PastTurn extends Pick<Turn, "message" | "images" | "context" | "feedback" | "ended"> {
  readonly unprompted: boolean
}

export interface LostWork extends Pick<Turn, "images" | "feedback"> {
  readonly subscriptions: Update["subscriptions"]
  readonly mergeReviews: ReadonlyArray<NonNullable<Update["mergeReviews"]>[number]>
  readonly cutOff: CutOffWork
}

export const wakes = (lost: LostWork | null) => lost !== null && lost.cutOff.inARow <= WAKES_AT_MOST

export const glassWentAway = ({ ending }: TurnEnd) =>
  Predicate.isTagged(ending, "CutOff") || Predicate.isTagged(ending, "Interrupted")

export const givenBack = (context: Turn["context"]): CutOffWork["messages"] =>
  Predicate.isTagged(context, "Update") ? (context.cutOff?.messages ?? []) : []

const wasLost = ({ ended }: PastTurn) => ended !== null && glassWentAway(ended)

const startedByUser = ({ unprompted, context }: PastTurn) => !unprompted && context === null

const messagesOf = ({ message, context, unprompted }: PastTurn): CutOffWork["messages"] =>
  unprompted || Predicate.isTagged(context, "Update")
    ? givenBack(context)
    : [
        {
          text: message,
          sender: Predicate.isTagged(context, "AgentMessage") ? context.sender : null,
        },
      ]

export const lostWork = (sinceLastUpdate: ReadonlyArray<PastTurn>): LostWork | null => {
  const [first] = sinceLastUpdate

  const lostUpdate =
    first !== undefined && wasLost(first) && Predicate.isTagged(first.context, "Update")
      ? first.context
      : null

  const subscriptions = lostUpdate?.subscriptions ?? []
  const mergeReviews = lostUpdate?.mergeReviews ?? []

  const lost = sinceLastUpdate
    .slice(Math.max(0, sinceLastUpdate.findLastIndex(startedByUser)))
    .filter(wasLost)

  if (lost.length === 0 && subscriptions.length === 0 && mergeReviews.length === 0) return null

  const lostWakes = sinceLastUpdate.length === 1 ? (lostUpdate?.cutOff?.inARow ?? 0) : 0

  return {
    subscriptions,
    mergeReviews,
    images: lost.flatMap(({ images }) => images),
    feedback: lost.flatMap(({ feedback }) => feedback),
    cutOff: { inARow: lostWakes + 1, messages: lost.flatMap(messagesOf) },
  }
}

export const withLostNews = (
  lost: Update["subscriptions"],
  told: Update["subscriptions"],
): Update["subscriptions"] => [
  ...lost.map((before) => {
    const since = told.find(({ subscriptionId }) => subscriptionId === before.subscriptionId)

    return since === undefined
      ? before
      : { ...since, events: Arr.appendAll(before.events, since.events) }
  }),
  ...told.filter(
    ({ subscriptionId }) => !lost.some((before) => before.subscriptionId === subscriptionId),
  ),
]
