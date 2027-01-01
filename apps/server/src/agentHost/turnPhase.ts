import {
  type AgentEvent,
  type BackgroundWork,
  BackgroundWorkEnded,
  holdsTurn as holdsRunningTurn,
  type Turn,
  TurnFailed,
  type TurnMessage,
  TurnStarted,
  TurnStopped,
} from "@glass/contracts"
import { Data, type DateTime, type Deferred } from "effect"
import { randomUUID } from "node:crypto"
import type { DeliveredMessage } from "./deliveredMessage"
import type { SteersNotTakenIn } from "./protocol"
import { isAsked, type RequestInput } from "./requests"

export interface Steer extends DeliveredMessage {
  readonly id: string
}

export type StopEnding = typeof TurnStopped.Type | typeof TurnFailed.Type

export const overBudget = TurnFailed.make({
  reason:
    "The agent wrote more than its host can keep while Glass is away, so the host stopped this Turn. Everything it wrote up to here is kept.",
})

export interface Steering {
  readonly steers: ReadonlyArray<Steer>
  readonly turn: Pick<Turn, "id" | "parts">
}

export interface TurnMachine<State extends Steering, Input, Command> {
  readonly step: (
    state: State | null,
    input: Input | RequestInput,
    now: DateTime.Utc,
    stopping: StopEnding | null,
  ) => {
    readonly state: State | null
    readonly events: ReadonlyArray<AgentEvent>
    readonly commands?: ReadonlyArray<Command>
  }
  readonly begin: (
    turnId: string,
    message: TurnMessage,
    at: DateTime.Utc,
    endedWhileIdle: ReadonlyArray<BackgroundWork>,
    onItsOwn: boolean,
  ) => State
  readonly startsRun: (input: Input) => boolean
  readonly endsBackgroundWork?: (input: Input) => BackgroundWork | null
  readonly exitInput: Input
  readonly stoppedReason: string
}

export interface Stop {
  readonly by: "you" | "overBudget"
  readonly handedBack: Deferred.Deferred<SteersNotTakenIn>
}

export type Phase<State> = Data.TaggedEnum<{
  Idle: { readonly endedWhileIdle: ReadonlyArray<BackgroundWork> }
  Running: { readonly state: State }
  Stopping: { readonly state: State; readonly stop: Stop }
  Exited: {}
}>

interface PhaseOf extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Phase<this["A"]>
}

export const Phase = Data.taggedEnum<PhaseOf>()

export type Happening<Input> = Data.TaggedEnum<{
  Begin: { readonly turnId: string; readonly message: TurnMessage; readonly at: DateTime.Utc }
  Take: { readonly input: Input; readonly at: DateTime.Utc }
  Exit: { readonly at: DateTime.Utc }
  Steer: { readonly steer: Steer }
  Drop: { readonly ids: ReadonlyArray<string> }
  Stop: { readonly turnId: string; readonly stop: Stop }
}>

interface HappeningOf extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Happening<this["A"]>
}

export const Happening = Data.taggedEnum<HappeningOf>()

interface Advanced<State, Command> {
  readonly phase: Phase<State>
  readonly events: ReadonlyArray<AgentEvent>
  readonly commands: ReadonlyArray<Command>
  readonly withdrawn: ReadonlyArray<string>
}

export const idle: Phase<never> = Phase.Idle({ endedWhileIdle: [] })

export const holdsTurn = <State>(
  phase: Phase<State>,
): phase is Extract<Phase<State>, { readonly state: State }> =>
  Phase.$is("Running")(phase) || Phase.$is("Stopping")(phase)

export const turnStateOf = <State>(phase: Phase<State>): State | null =>
  holdsTurn(phase) ? phase.state : null

export const runningTurnOf = <State extends Steering>(phase: Phase<State>) =>
  turnStateOf(phase)?.turn.id ?? null

export const heldSteersOf = <State extends Steering>(phase: Phase<State>) =>
  turnStateOf(phase)?.steers ?? []

const waitingRequestsOf = ({ turn }: Steering) =>
  turn.parts.filter(holdsRunningTurn).map(({ requestId }) => requestId)

const endingOf = (stop: Stop): StopEnding => (stop.by === "you" ? TurnStopped.make({}) : overBudget)

const withState = <State>(
  phase: Extract<Phase<State>, { readonly state: State }>,
  state: State,
): Phase<State> => ({ ...phase, state })

const quiet = <State>(phase: Phase<State>): Advanced<State, never> => ({
  phase,
  events: [],
  commands: [],
  withdrawn: [],
})

const take = <State extends Steering, Input, Command>(
  machine: TurnMachine<State, Input, Command>,
  phase: Phase<State>,
  input: Input,
  at: DateTime.Utc,
): Advanced<State, Command> => {
  if (isAsked(input) && !Phase.$is("Running")(phase))
    return { ...quiet(phase), withdrawn: [input.part.requestId] }

  if (Phase.$is("Exited")(phase)) return quiet(phase)

  let current: Phase<State> = phase
  const opened: Array<AgentEvent> = []

  if (Phase.$is("Idle")(current)) {
    const work = machine.endsBackgroundWork?.(input) ?? null

    const endedWhileIdle =
      work === null ? current.endedWhileIdle : [...current.endedWhileIdle, work]

    current = Phase.Idle({ endedWhileIdle })

    if (machine.startsRun(input)) {
      const [first, ...rest] = endedWhileIdle

      const unprompted = {
        message: "",
        images: [],
        context: first === undefined ? null : BackgroundWorkEnded.make({ work: [first, ...rest] }),
      }

      const turnId = randomUUID()
      current = Phase.Running({ state: machine.begin(turnId, unprompted, at, [], true) })
      opened.push(TurnStarted.make({ turnId, ...unprompted, feedback: [], sentAt: at }))
    }
  }

  const stepped = machine.step(
    turnStateOf(current),
    input,
    at,
    Phase.$is("Stopping")(current) ? endingOf(current.stop) : null,
  )

  const events = [...opened, ...stepped.events]
  const commands = stepped.commands ?? []

  if (!holdsTurn(current)) return { phase: current, events, commands, withdrawn: [] }

  return {
    phase: stepped.state === null ? idle : withState(current, stepped.state),
    events,
    commands,
    withdrawn: stepped.state === null ? waitingRequestsOf(current.state) : [],
  }
}

export const advance = <State extends Steering, Input, Command>(
  machine: TurnMachine<State, Input, Command>,
  phase: Phase<State>,
  happening: Happening<Input>,
): Advanced<State, Command> => {
  const unchanged = quiet(phase)

  const changed = (next: Phase<State>) => quiet(next)

  return Happening.$match(happening, {
    Begin: ({ turnId, message, at }) =>
      Phase.$is("Idle")(phase)
        ? changed(
            Phase.Running({
              state: machine.begin(turnId, message, at, phase.endedWhileIdle, false),
            }),
          )
        : unchanged,
    Take: ({ input, at }) => take(machine, phase, input, at),
    Exit: ({ at }) => ({ ...take(machine, phase, machine.exitInput, at), phase: Phase.Exited() }),
    Steer: ({ steer }) =>
      Phase.$is("Running")(phase)
        ? changed(withState(phase, { ...phase.state, steers: [...phase.state.steers, steer] }))
        : unchanged,
    Drop: ({ ids }) =>
      holdsTurn(phase)
        ? changed(
            withState(phase, {
              ...phase.state,
              steers: phase.state.steers.filter(({ id }) => !ids.includes(id)),
            }),
          )
        : unchanged,
    Stop: ({ turnId, stop }) =>
      Phase.$is("Running")(phase) && turnId === phase.state.turn.id
        ? changed(Phase.Stopping({ state: phase.state, stop }))
        : unchanged,
  })
}
