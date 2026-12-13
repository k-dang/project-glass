import { Data, Match } from "effect"

export type IdleRelease = Data.TaggedEnum<{
  Busy: { readonly turn: boolean; readonly working: boolean; readonly armed: number }
  Armed: { readonly token: number }
  Released: {}
}>

export const IdleRelease = Data.taggedEnum<IdleRelease>()

export type IdleEvent =
  | { readonly type: "turnChanged"; readonly running: boolean }
  | { readonly type: "workingChanged"; readonly working: boolean }
  | { readonly type: "touched" }
  | { readonly type: "elapsed"; readonly token: number }

export type IdleEffect =
  | { readonly type: "none" | "disarm" | "retire" }
  | { readonly type: "arm"; readonly token: number }

export interface IdleStep {
  readonly state: IdleRelease
  readonly effect: IdleEffect
}

export const startingIdleRelease: IdleRelease = IdleRelease.Busy({
  turn: false,
  working: false,
  armed: 0,
})

const kept = (state: IdleRelease): IdleStep => ({ state, effect: { type: "none" } })

const busy = (
  turn: boolean,
  working: boolean,
  armed: number,
  effect: "none" | "disarm",
): IdleStep => ({
  state: IdleRelease.Busy({ turn, working, armed }),
  effect: { type: effect },
})

const armedAfter = (armed: number): IdleStep => ({
  state: IdleRelease.Armed({ token: armed + 1 }),
  effect: { type: "arm", token: armed + 1 },
})

const stepBusy = (
  state: Extract<IdleRelease, { readonly _tag: "Busy" }>,
  event: IdleEvent,
): IdleStep => {
  const next = Match.value(event).pipe(
    Match.discriminatorsExhaustive("type")({
      turnChanged: ({ running }) => ({ turn: running, working: state.working }),
      workingChanged: ({ working }) => ({ turn: state.turn, working }),
      touched: () => ({ turn: state.turn, working: state.working }),
      elapsed: () => null,
    }),
  )

  if (next === null) return kept(state)

  return next.turn || next.working
    ? busy(next.turn, next.working, state.armed, "none")
    : armedAfter(state.armed)
}

const stepArmed = (
  state: Extract<IdleRelease, { readonly _tag: "Armed" }>,
  event: IdleEvent,
): IdleStep =>
  Match.value(event).pipe(
    Match.withReturnType<IdleStep>(),
    Match.discriminatorsExhaustive("type")({
      turnChanged: ({ running }) =>
        running ? busy(true, false, state.token, "disarm") : armedAfter(state.token),
      workingChanged: ({ working }) =>
        working ? busy(false, true, state.token, "disarm") : armedAfter(state.token),
      touched: () => armedAfter(state.token),
      elapsed: ({ token }) =>
        token === state.token
          ? { state: IdleRelease.Released(), effect: { type: "retire" } }
          : kept(state),
    }),
  )

export const stepIdleRelease = (state: IdleRelease, event: IdleEvent): IdleStep =>
  IdleRelease.$match(state, {
    Busy: (current) => stepBusy(current, event),
    Armed: (current) => stepArmed(current, event),
    Released: (current) => kept(current),
  })
