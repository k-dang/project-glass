import {
  type TurnEnd,
  type TurnEnding,
  TurnCutOff,
  TurnFailed,
  TurnInterrupted,
  TurnStopped,
} from "@glass/contracts"
import { type DateTime, Match, Predicate } from "effect"

export const turnPhases = ["sent", "delivered", "stopping"] as const

export type TurnPhase = (typeof turnPhases)[number]

export interface UnfinishedTurn {
  readonly phase: TurnPhase
  readonly redelivers: boolean
}

export interface EndedTurn {
  readonly phase: "ended"
  readonly ended: TurnEnd
}

export type TurnState = UnfinishedTurn | EndedTurn

export type TurnEvent =
  | { readonly type: "handOver" | "deliveryLost" | "stop" | "notOnHost" | "displaced" }
  | { readonly type: "refused"; readonly reason: string }
  | { readonly type: "glassRestarted"; readonly hostKept: boolean }
  | { readonly type: "hostEnded"; readonly ended: TurnEnd }

export const displacedReason = "The agent started a Turn of its own before this one reached it."

const ending =
  (at: DateTime.Utc) =>
  (made: TurnEnding): EndedTurn => ({ phase: "ended", ended: { at, ending: made } })

const stepEnded = (state: EndedTurn, event: TurnEvent): TurnState =>
  event.type === "hostEnded" && Predicate.isTagged(state.ended.ending, "CutOff")
    ? { phase: "ended", ended: event.ended }
    : state

const stepStopping = (state: UnfinishedTurn, event: TurnEvent, at: DateTime.Utc): TurnState =>
  Match.value(event).pipe(
    Match.withReturnType<TurnState>(),
    Match.discriminatorsExhaustive("type")({
      handOver: () => state,
      stop: () => state,
      glassRestarted: ({ hostKept }) => (hostKept ? state : ending(at)(TurnStopped.make({}))),
      refused: () => ending(at)(TurnStopped.make({})),
      deliveryLost: () => ending(at)(TurnStopped.make({})),
      notOnHost: () => ending(at)(TurnStopped.make({})),
      displaced: () => ending(at)(TurnStopped.make({})),
      hostEnded: ({ ended }) => ({ phase: "ended", ended }),
    }),
  )

const stepRunning = (state: UnfinishedTurn, event: TurnEvent, at: DateTime.Utc): TurnState => {
  const ends = ending(at)
  const sent = state.phase === "sent"

  return Match.value(event).pipe(
    Match.withReturnType<TurnState>(),
    Match.discriminatorsExhaustive("type")({
      handOver: () => ({ ...state, phase: "delivered" }),
      refused: ({ reason }) =>
        state.redelivers ? { ...state, phase: "sent" } : ends(TurnFailed.make({ reason })),
      deliveryLost: () => (state.redelivers ? state : ends(TurnCutOff.make({}))),
      stop: () => (sent ? ends(TurnStopped.make({})) : { ...state, phase: "stopping" }),
      notOnHost: () =>
        sent ? state : state.redelivers ? { ...state, phase: "sent" } : ends(TurnCutOff.make({})),
      glassRestarted: ({ hostKept }) =>
        sent
          ? state.redelivers
            ? state
            : ends(TurnInterrupted.make({}))
          : hostKept
            ? state
            : stepRunning(state, { type: "notOnHost" }, at),
      hostEnded: ({ ended }) =>
        state.redelivers && Predicate.isTagged(ended.ending, "Stopped")
          ? state
          : { phase: "ended", ended },
      displaced: () => ends(TurnFailed.make({ reason: displacedReason })),
    }),
  )
}

export const stepTurn = (state: TurnState, event: TurnEvent, at: DateTime.Utc): TurnState =>
  Match.value(state).pipe(
    Match.withReturnType<TurnState>(),
    Match.when({ phase: "ended" }, (ended) => stepEnded(ended, event)),
    Match.when({ phase: "stopping" }, (stopping) => stepStopping(stopping, event, at)),
    Match.orElse((running) => stepRunning(running, event, at)),
  )

export const takesParts = (state: TurnState) =>
  state.phase !== "ended" || !Predicate.isTagged(state.ended.ending, "Failed")

export const needsDelivery = (before: TurnState, after: TurnState, event: TurnEvent) =>
  after.phase === "sent" && (before.phase !== "sent" || event.type === "glassRestarted")
