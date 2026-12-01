import { type MessageWithContext, type TurnMessage, withContextOf } from "@glass/contracts"
import {
  type Cause,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Predicate,
  Queue,
  Scope,
  Stream,
} from "effect"
import { HostThreadError, type HostEvent, type SteersNotTakenIn } from "./protocol"
import {
  advance,
  Happening,
  heldSteersOf,
  idle,
  Phase,
  runningTurnOf,
  type Steer,
  type Steering,
  type Stop,
  type TurnMachine,
} from "./turnPhase"

export interface Cancelled {
  readonly steers: ReadonlyArray<string>
  readonly others: ReadonlyArray<MessageWithContext>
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
  readonly report: (event: HostEvent) => Effect.Effect<boolean>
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

  const handBack = (cancelled: Cancelled) => {
    const dropped = commit(Happening.Drop({ ids: cancelled.steers }))

    return [
      ...heldSteersOf(dropped.before)
        .filter(({ id }) => cancelled.steers.includes(id))
        .map(withContextOf),
      ...cancelled.others,
    ]
  }

  const stopWith = (turnId: string, stop: Stop) => {
    const stopping = commit(Happening.Stop({ turnId, stop }))

    return stopping.phase === stopping.before ? null : heldSteersOf(stopping.before)
  }

  const stopOverBudget = Effect.suspend(() => {
    const current = phase

    if (!Phase.$is("Running")(current)) return Effect.void

    const handedBack = Deferred.makeUnsafe<SteersNotTakenIn>()
    const held = stopWith(current.state.turn.id, { by: "overBudget", handedBack })

    return held === null
      ? Effect.void
      : cancel(held).pipe(
          Effect.map(handBack),
          Effect.onExit((exit) => Deferred.done(handedBack, exit)),
          Effect.forkIn(scope),
          Effect.asVoid,
        )
  })

  const settle = Effect.fnUntraced(function* ({
    before,
    phase: after,
    events,
    commands,
  }: ReturnType<typeof commit>) {
    const handedBack =
      Phase.$is("Stopping")(before) && before.stop.by === "overBudget"
        ? before.stop.handedBack
        : null

    const full = yield* Effect.forEach(events, (event) =>
      handedBack !== null && Predicate.isTagged(event, "TurnEnded")
        ? Deferred.await(handedBack).pipe(
            Effect.flatMap((steers) =>
              report(steers.length === 0 ? event : { ...event, steersNotTakenIn: steers }),
            ),
          )
        : report(event),
    )

    if (full.includes(true)) yield* stopOverBudget

    if (runningTurnOf(before) !== runningTurnOf(after)) yield* turnChanged(runningTurnOf(after))

    if (run !== undefined)
      yield* Effect.forEach(commands, (command) => run(command, offer), { discard: true })
  })

  const settleNow = (happening: (at: DateTime.Utc) => Happening<Input>) =>
    Effect.flatMap(DateTime.now, (at) => settle(commit(happening(at))))

  const offer = (input: Input): Effect.Effect<void> =>
    Queue.offer(
      steps,
      settleNow((at) => Happening.Take({ input, at })),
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

  yield* options.events.pipe(
    Stream.runForEach(offer),
    Effect.catchCause((cause) => Effect.logWarning(`${options.harness} stopped`, cause)),
    Effect.andThen(
      Queue.offer(
        steps,
        settleNow((at) => Happening.Exit({ at })),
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
        const held = stopWith(turnId, { by: "you" })

        if (held !== null)
          return Effect.uninterruptibleMask((restore) =>
            cancel(held).pipe(
              Effect.forkIn(scope),
              Effect.flatMap((cancelling) => restore(Fiber.join(cancelling))),
              Effect.map(handBack),
            ),
          )

        return Effect.succeed(runningTurnOf(phase) === turnId ? [] : null)
      }),
    offer,
    begin: (turnId: string, message: TurnMessage) => onLoop(open(turnId, message)),
  }
})
