import {
  TurnCutOff,
  TurnEnd,
  type TurnEnding,
  TurnFailed,
  TurnInterrupted,
  TurnStopped,
} from "@glass/contracts"
import { type DateTime, Match, Predicate, Schema } from "effect"

export const turnPhases = ["sent", "delivered", "stopping"] as const

export type TurnPhase = (typeof turnPhases)[number]

export interface UnfinishedTurn {
  readonly phase: TurnPhase
  readonly redelivers: boolean
}

export interface EndedTurn {
  readonly phase: "ended"
  readonly ended: TurnEnd
  readonly hostEnded: boolean
}

export type TurnState = UnfinishedTurn | EndedTurn

export const TurnStateRow = Schema.Union([
  Schema.Struct({
    id: Schema.String,
    phase: Schema.Literals(turnPhases),
    redelivers: Schema.BooleanFromBit,
    ended: Schema.Null,
  }),
  Schema.Struct({
    id: Schema.String,
    phase: Schema.Null,
    redelivers: Schema.BooleanFromBit,
    ended: Schema.fromJsonString(TurnEnd),
    hostEnded: Schema.BooleanFromBit,
  }),
])

export const stateOf = (row: typeof TurnStateRow.Type): TurnState =>
  row.ended === null
    ? { phase: row.phase, redelivers: row.redelivers }
    : { phase: "ended", ended: row.ended, hostEnded: row.hostEnded }

export type TurnEvent =
  | {
      readonly type:
        | "handOver"
        | "deliveryLost"
        | "stop"
        | "notOnHost"
        | "glassRestarted"
        | "displaced"
        | "busy"
    }
  | { readonly type: "refused"; readonly reason: string }
  | { readonly type: "hostEnded"; readonly ended: TurnEnd }

export type TurnEffect = "none" | "closeParts" | "clearParts" | "redeliver" | "handBackSteers"

export interface TurnStep {
  readonly state: TurnState
  readonly effect: TurnEffect
}

export const displacedReason = "The agent started a Turn of its own before this one reached it."

const neverReached = TurnFailed.make({ reason: displacedReason, undelivered: true })

const kept = (state: TurnState): TurnStep => ({ state, effect: "none" })

const moved = (state: UnfinishedTurn, phase: TurnPhase): TurnStep => ({
  state: { ...state, phase },
  effect: "none",
})

const sentAgain = (state: UnfinishedTurn, effect: "clearParts" | "redeliver"): TurnStep => ({
  state: { ...state, phase: "sent" },
  effect,
})

const endedBy =
  (at: DateTime.Utc) =>
  (ending: TurnEnding): TurnStep => ({
    state: { phase: "ended", ended: { at, ending }, hostEnded: false },
    effect: "closeParts",
  })

const hostEnded = (ended: TurnEnd): TurnStep => ({
  state: { phase: "ended", ended, hostEnded: true },
  effect: "none",
})

const runningEndedByHost = (state: UnfinishedTurn, ended: TurnEnd) =>
  state.redelivers && Predicate.isTagged(ended.ending, "Stopped") ? kept(state) : hostEnded(ended)

const stepEnded = (state: EndedTurn, event: TurnEvent): TurnStep => {
  if (event.type !== "hostEnded") return kept(state)

  if (Predicate.isTagged(state.ended.ending, "CutOff")) return hostEnded(event.ended)

  return state.hostEnded
    ? kept(state)
    : { state: { ...state, hostEnded: true }, effect: "handBackSteers" }
}

const stepSent = (state: UnfinishedTurn, event: TurnEvent, at: DateTime.Utc): TurnStep => {
  const ends = endedBy(at)

  return Match.value(event).pipe(
    Match.withReturnType<TurnStep>(),
    Match.discriminatorsExhaustive("type")({
      handOver: () => moved(state, "delivered"),
      refused: ({ reason }) => (state.redelivers ? kept(state) : ends(TurnFailed.make({ reason }))),
      deliveryLost: () => kept(state),
      stop: () => ends(TurnStopped.make({})),
      notOnHost: () => kept(state),
      glassRestarted: () =>
        state.redelivers ? sentAgain(state, "redeliver") : ends(TurnInterrupted.make({})),
      hostEnded: ({ ended }) => runningEndedByHost(state, ended),
      displaced: () => ends(neverReached),
      busy: () => kept(state),
    }),
  )
}

const stepDelivered = (state: UnfinishedTurn, event: TurnEvent, at: DateTime.Utc): TurnStep => {
  const ends = endedBy(at)

  return Match.value(event).pipe(
    Match.withReturnType<TurnStep>(),
    Match.discriminatorsExhaustive("type")({
      handOver: () => kept(state),
      refused: ({ reason }) =>
        state.redelivers ? sentAgain(state, "clearParts") : ends(TurnFailed.make({ reason })),
      deliveryLost: () => (state.redelivers ? kept(state) : ends(TurnCutOff.make({}))),
      stop: () => moved(state, "stopping"),
      notOnHost: () =>
        state.redelivers ? sentAgain(state, "redeliver") : ends(TurnCutOff.make({})),
      glassRestarted: () => kept(state),
      hostEnded: ({ ended }) => runningEndedByHost(state, ended),
      displaced: () => ends(neverReached),
      busy: () => ends(neverReached),
    }),
  )
}

const stepStopping = (state: UnfinishedTurn, event: TurnEvent, at: DateTime.Utc): TurnStep => {
  const stopped = () => endedBy(at)(TurnStopped.make({}))

  return Match.value(event).pipe(
    Match.withReturnType<TurnStep>(),
    Match.discriminatorsExhaustive("type")({
      handOver: () => kept(state),
      stop: () => kept(state),
      glassRestarted: () => kept(state),
      refused: stopped,
      deliveryLost: stopped,
      notOnHost: stopped,
      displaced: stopped,
      busy: stopped,
      hostEnded: ({ ended }) => hostEnded(ended),
    }),
  )
}

export const stepTurn = (state: TurnState, event: TurnEvent, at: DateTime.Utc): TurnStep =>
  Match.value(state).pipe(
    Match.withReturnType<TurnStep>(),
    Match.when({ phase: "ended" }, (ended) => stepEnded(ended, event)),
    Match.when({ phase: "sent" }, (sent) => stepSent(sent, event, at)),
    Match.when({ phase: "delivered" }, (delivered) => stepDelivered(delivered, event, at)),
    Match.orElse((stopping) => stepStopping(stopping, event, at)),
  )

export const takesParts = (state: TurnState) =>
  state.phase !== "ended" || !Predicate.isTagged(state.ended.ending, "Failed")
