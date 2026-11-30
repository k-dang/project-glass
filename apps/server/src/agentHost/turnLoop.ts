import {
  type AgentEvent,
  type BackgroundWork,
  BackgroundWorkEnded,
  type MessageWithContext,
  TurnFailed,
  type TurnMessage,
  TurnStarted,
  TurnStopped,
  withContextOf,
} from "@glass/contracts"
import type { DeliveredMessage } from "./deliveredMessage"
import {
  type Cause,
  Data,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Predicate,
  Queue,
  Scope,
  Stream,
} from "effect"
import { randomUUID } from "node:crypto"
import { HostThreadError, type HostEvent, type SteersNotTakenIn } from "./protocol"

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
  readonly turn: { readonly id: string }
}

export interface TurnMachine<State extends Steering, Input, Command> {
  readonly step: (
    state: State | null,
    input: Input,
    now: DateTime.Utc,
    stopping: StopEnding | null,
  ) => {
    readonly state: State | null
    readonly events: ReadonlyArray<AgentEvent>
    readonly commands?: ReadonlyArray<Command>
  }
  readonly begin: (turnId: string, message: TurnMessage, at: DateTime.Utc) => State
  readonly startsRun: (input: Input) => boolean
  readonly endsBackgroundWork?: (input: Input) => BackgroundWork | null
  readonly exitInput: Input
  readonly stoppedReason: string
}

export type Stop =
  | { readonly by: "you" }
  | { readonly by: "overBudget"; readonly handedBack: Deferred.Deferred<SteersNotTakenIn> }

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
  Stop: { readonly turnId: string | null; readonly stop: Stop }
}>

interface HappeningOf extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Happening<this["A"]>
}

export const Happening = Data.taggedEnum<HappeningOf>()

interface Advanced<State, Command> {
  readonly phase: Phase<State>
  readonly events: ReadonlyArray<AgentEvent>
  readonly commands: ReadonlyArray<Command>
}

export interface Cancelled {
  readonly steers: ReadonlyArray<string>
  readonly others: ReadonlyArray<MessageWithContext>
}

export const idle: Phase<never> = Phase.Idle({ endedWhileIdle: [] })

const turnStateOf = <State>(phase: Phase<State>): State | null =>
  Phase.$is("Running")(phase) || Phase.$is("Stopping")(phase) ? phase.state : null

const runningTurnOf = <State extends Steering>(phase: Phase<State>) =>
  turnStateOf(phase)?.turn.id ?? null

const heldSteersOf = <State extends Steering>(phase: Phase<State>) =>
  turnStateOf(phase)?.steers ?? []

const endingOf = (stop: Stop): StopEnding => (stop.by === "you" ? TurnStopped.make({}) : overBudget)

const withState = <State>(phase: Phase<State>, state: State): Phase<State> =>
  Phase.$is("Running")(phase) || Phase.$is("Stopping")(phase) ? { ...phase, state } : phase

const take = <State extends Steering, Input, Command>(
  machine: TurnMachine<State, Input, Command>,
  phase: Phase<State>,
  input: Input,
  at: DateTime.Utc,
): Advanced<State, Command> => {
  if (Phase.$is("Exited")(phase)) return { phase, events: [], commands: [] }

  let current = phase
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
      current = Phase.Running({ state: machine.begin(turnId, unprompted, at) })
      opened.push(TurnStarted.make({ turnId, ...unprompted, feedback: [], sentAt: at }))
    }
  }

  const stepped = machine.step(
    turnStateOf(current),
    input,
    at,
    Phase.$is("Stopping")(current) ? endingOf(current.stop) : null,
  )

  const after =
    stepped.state !== null
      ? withState(current, stepped.state)
      : turnStateOf(current) === null
        ? current
        : idle

  return { phase: after, events: [...opened, ...stepped.events], commands: stepped.commands ?? [] }
}

export const advance = <State extends Steering, Input, Command>(
  machine: TurnMachine<State, Input, Command>,
  phase: Phase<State>,
  happening: Happening<Input>,
): Advanced<State, Command> => {
  const unchanged = { phase, events: [], commands: [] }
  const state = turnStateOf(phase)

  const changed = (next: Phase<State>) => ({ ...unchanged, phase: next })

  return Happening.$match(happening, {
    Begin: ({ turnId, message, at }) =>
      Phase.$is("Idle")(phase)
        ? changed(Phase.Running({ state: machine.begin(turnId, message, at) }))
        : unchanged,
    Take: ({ input, at }) => take(machine, phase, input, at),
    Exit: ({ at }) => ({ ...take(machine, phase, machine.exitInput, at), phase: Phase.Exited() }),
    Steer: ({ steer }) =>
      Phase.$is("Running")(phase)
        ? changed(
            Phase.Running({ state: { ...phase.state, steers: [...phase.state.steers, steer] } }),
          )
        : unchanged,
    Drop: ({ ids }) =>
      state === null
        ? unchanged
        : changed(
            withState(phase, {
              ...state,
              steers: state.steers.filter(({ id }) => !ids.includes(id)),
            }),
          ),
    Stop: ({ turnId, stop }) =>
      Phase.$is("Running")(phase) && (turnId === null || turnId === phase.state.turn.id)
        ? changed(Phase.Stopping({ state: phase.state, stop }))
        : unchanged,
  })
}

export const runTurns = Effect.fnUntraced(function* <
  State extends Steering,
  Input,
  Command,
  E,
>(options: {
  readonly harness: string
  readonly machine: TurnMachine<State, Input, Command>
  readonly events: Stream.Stream<Input, E>
  readonly report: (event: HostEvent) => Effect.Effect<void>
  readonly turnChanged: (turnId: string | null) => Effect.Effect<void>
  readonly cancel: (held: ReadonlyArray<Steer>) => Effect.Effect<Cancelled>
  readonly run?: (
    command: Command,
    offer: (input: Input) => Effect.Effect<void>,
  ) => Effect.Effect<void>
}) {
  const { machine, report, turnChanged, cancel, run } = options
  const scope = yield* Scope.Scope
  const steps = yield* Queue.unbounded<Effect.Effect<void>, Cause.Done>()
  const closed = yield* Deferred.make<void>()
  let phase: Phase<State> = idle

  const commit = (happening: Happening<Input>) => {
    const before = phase
    const advanced = advance(machine, before, happening)
    phase = advanced.phase

    return { before, ...advanced }
  }

  const stoppedError = () => new HostThreadError({ message: machine.stoppedReason })

  const withHandedBack = (before: Phase<State>, event: AgentEvent) =>
    Phase.$is("Stopping")(before) &&
    before.stop.by === "overBudget" &&
    Predicate.isTagged(event, "TurnEnded") &&
    event.turnId === before.state.turn.id
      ? Deferred.await(before.stop.handedBack).pipe(
          Effect.map((steers): HostEvent =>
            steers.length === 0 ? event : { ...event, steersNotTakenIn: steers },
          ),
        )
      : Effect.succeed<HostEvent>(event)

  const settle = Effect.fnUntraced(function* ({
    before,
    phase: after,
    events,
    commands,
  }: ReturnType<typeof commit>) {
    yield* Effect.forEach(
      events,
      (event) => Effect.flatMap(withHandedBack(before, event), report),
      {
        discard: true,
      },
    )

    if (runningTurnOf(before) !== runningTurnOf(after)) yield* turnChanged(runningTurnOf(after))

    if (run !== undefined)
      yield* Effect.forEach(commands, (command) => run(command, offer), { discard: true })
  })

  const offer = (input: Input): Effect.Effect<void> =>
    Queue.offer(
      steps,
      Effect.flatMap(DateTime.now, (at) => settle(commit(Happening.Take({ input, at })))),
    ).pipe(Effect.asVoid)

  const onLoop = Effect.fnUntraced(function* <A>(step: Effect.Effect<A, HostThreadError>) {
    const reply = yield* Deferred.make<A, HostThreadError>()

    if (!(yield* Queue.offer(steps, Deferred.into(step, reply).pipe(Effect.asVoid))))
      return yield* stoppedError()

    return yield* Deferred.await(reply).pipe(
      Effect.raceFirst(Fiber.await(loop).pipe(Effect.andThen(Effect.fail(stoppedError())))),
    )
  })

  const open = Effect.fnUntraced(function* (turnId: string, message: TurnMessage) {
    const begun = commit(Happening.Begin({ turnId, message, at: yield* DateTime.now }))

    if (begun.phase !== begun.before) return yield* settle(begun)

    if (Phase.$is("Exited")(begun.before)) return yield* stoppedError()

    return yield* new HostThreadError({ message: "The Thread is still working on a Turn." })
  })

  const handBack = Effect.fnUntraced(function* (held: ReadonlyArray<Steer>) {
    const cancelled = yield* cancel(held)
    const dropped = commit(Happening.Drop({ ids: cancelled.steers }))
    const kept = heldSteersOf(dropped.phase)

    return [
      ...heldSteersOf(dropped.before)
        .filter((steer) => !kept.includes(steer))
        .map(withContextOf),
      ...cancelled.others,
    ]
  })

  yield* options.events.pipe(
    Stream.runForEach(offer),
    Effect.catchCause((cause) => Effect.logWarning(`${options.harness} stopped`, cause)),
    Effect.andThen(
      Queue.offer(
        steps,
        Effect.flatMap(DateTime.now, (at) => settle(commit(Happening.Exit({ at })))),
      ),
    ),
    Effect.andThen(Queue.end(steps)),
    Effect.forkIn(scope),
  )

  const loop = yield* Stream.fromQueue(steps).pipe(
    Stream.runForEach((step) => step),
    Effect.andThen(Deferred.succeed(closed, undefined)),
    Effect.forkIn(scope),
  )

  return {
    closed: Deferred.await(closed),
    stopped: Effect.sync(() => Phase.$is("Exited")(phase)),
    steer: (steer: Steer) =>
      Effect.sync(() => {
        const steered = commit(Happening.Steer({ steer }))

        return steered.phase !== steered.before
      }),
    dropSteer: (id: string) => Effect.sync(() => void commit(Happening.Drop({ ids: [id] }))),
    stop: (turnId: string) =>
      Effect.suspend(() => {
        const stopping = commit(Happening.Stop({ turnId, stop: { by: "you" } }))

        if (stopping.phase !== stopping.before) return handBack(heldSteersOf(stopping.before))

        return Effect.succeed(runningTurnOf(stopping.before) === turnId ? [] : null)
      }),
    stopOverBudget: Effect.gen(function* () {
      const handedBack = yield* Deferred.make<SteersNotTakenIn>()

      const stopping = commit(
        Happening.Stop({ turnId: null, stop: { by: "overBudget", handedBack } }),
      )

      if (stopping.phase === stopping.before) return

      yield* handBack(heldSteersOf(stopping.before)).pipe(
        Effect.onExit((exit) => Deferred.done(handedBack, exit)),
        Effect.forkIn(scope),
      )
    }),
    offer,
    begin: (turnId: string, message: TurnMessage) => onLoop(open(turnId, message)),
  }
})
