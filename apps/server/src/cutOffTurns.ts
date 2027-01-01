import {
  type CutOffWork,
  saidDirectly,
  type Turn,
  type TurnEnd,
  type Update,
} from "@glass/contracts"
import { Array as Arr, Predicate } from "effect"

const WAKES_AT_MOST = 3

interface PastTurn extends Pick<Turn, "message" | "images" | "context" | "feedback" | "ended"> {
  readonly unprompted: boolean
  readonly outlivedByEarlier: boolean
}

export interface OwedWork extends Pick<Turn, "images" | "feedback"> {
  readonly subscriptions: Update["subscriptions"]
  readonly cutOff: CutOffWork | null
  readonly due: "aheadOfQueued" | "onceIdle" | "withNews"
}

export const glassWentAway = ({ ending }: TurnEnd) =>
  Predicate.isTagged(ending, "CutOff") || Predicate.isTagged(ending, "Interrupted")

export const givenBack = (context: Turn["context"]): CutOffWork["messages"] =>
  Predicate.isTagged(context, "Update") ? (context.cutOff?.messages ?? []) : []

export const textWithGivenBack = ({ message, context }: Pick<Turn, "message" | "context">) =>
  [message, ...givenBack(context).map(({ text }) => text)].join("\n")

const wasLost = ({ ended }: PastTurn) => ended !== null && glassWentAway(ended)

const wasInterrupted = ({ ended }: PastTurn) => Predicate.isTagged(ended?.ending, "Interrupted")

const agentWasBusy = ({ ended }: PastTurn) =>
  Predicate.isTagged(ended?.ending, "Failed") && ended.ending.undelivered === true

const reachedByUser = (turn: PastTurn) =>
  !turn.unprompted && saidDirectly(turn.context) && !agentWasBusy(turn)

const senderOf = (context: Turn["context"]) => {
  if (Predicate.isTagged(context, "AgentMessage")) return context.sender

  return Predicate.isTagged(context, "QuestionAnswered") ? (context.lead ?? null) : null
}

const messagesOf = ({ message, context, unprompted }: PastTurn): CutOffWork["messages"] =>
  unprompted || Predicate.isTagged(context, "Update")
    ? givenBack(context)
    : [
        {
          text: message,
          sender: senderOf(context),
        },
      ]

const nothingOwed: OwedWork = {
  subscriptions: [],
  images: [],
  feedback: [],
  cutOff: null,
  due: "withNews",
}

const unheardUpdate = (turn: PastTurn, isLead: boolean) =>
  Predicate.isTagged(turn.context, "Update") &&
  (agentWasBusy(turn) || wasInterrupted(turn) || (isLead && wasLost(turn)))
    ? turn.context
    : null

export const owedWork = (sinceLastUpdate: ReadonlyArray<PastTurn>, isLead: boolean): OwedWork => {
  const [first, ...since] = sinceLastUpdate

  if (first === undefined) return nothingOwed

  const unheard = unheardUpdate(first, isLead)
  const subscriptions = unheard?.subscriptions ?? []

  const givenBackTurns = sinceLastUpdate
    .slice(Math.max(0, sinceLastUpdate.findLastIndex(reachedByUser)))
    .filter((turn) => (turn === first && unheard !== null) || (isLead && wasLost(turn)))

  if (givenBackTurns.length === 0 && subscriptions.length === 0) return nothingOwed

  const owed = {
    subscriptions,
    images: givenBackTurns.flatMap(({ images }) => images),
    feedback: givenBackTurns.flatMap(({ feedback }) => feedback),
  }

  const messages = givenBackTurns.flatMap(messagesOf)
  const wakesBefore = unheard?.cutOff?.inARow ?? 0
  const lostATurn = givenBackTurns.some(wasLost) || (unheard !== null && wasLost(first))

  if (isLead && lostATurn) {
    const inARow = (since.length === 0 ? wakesBefore : 0) + 1

    return {
      ...owed,
      cutOff: { inARow, messages },
      due: inARow <= WAKES_AT_MOST ? "aheadOfQueued" : "withNews",
    }
  }

  const wasWake = wakesBefore > 0 && givenBackTurns.includes(first)

  const agentIsFree =
    wasInterrupted(first) || first.outlivedByEarlier || since.some((turn) => !agentWasBusy(turn))

  return {
    ...owed,
    cutOff: wasWake ? { inARow: wakesBefore, messages } : null,
    due: agentIsFree ? "onceIdle" : "withNews",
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
