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
  turnStateOf,
  type Steer,
  type Steering,
  type Stop,
  type TurnMachine,
} from "./turnPhase"
import { warn } from "../diagnosticLog"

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
  readonly harness: "pi" | "Claude Code" | "Codex"
  readonly machine: TurnMachine<State, Input, Command>
  readonly events: Stream.Stream<Input, E>
  readonly report: (event: HostEvent) => Effect.Effect<boolean>
  readonly turnChanged: (turnId: string | null) => Effect.Effect<void>
  readonly cancel: (held: ReadonlyArray<Steer>) => Effect.Effect<Cancelled>
  readonly withdraw: (requestId: string) => Effect.Effect<void>
  readonly run?: (
    command: Command,
    offer: (input: Input) => Effect.Effect<void>,
  ) => Effect.Effect<void>
}) {
  const { machine, report, turnChanged, cancel, withdraw, run } = options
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

  const stopWith = (turnId: string, by: Stop["by"]) =>
    Effect.suspend(() => {
      const handedBack = Deferred.makeUnsafe<SteersNotTakenIn>()
      const stopping = commit(Happening.Stop({ turnId, stop: { by, handedBack } }))

      if (stopping.phase === stopping.before) return Effect.succeed(null)

      return cancel(heldSteersOf(stopping.before)).pipe(
        Effect.map(handBack),
        Effect.onExit((exit) => Deferred.done(handedBack, exit)),
        Effect.forkIn(scope),
        Effect.as(handedBack),
      )
    }).pipe(Effect.uninterruptible)

  const stopOverBudget = Effect.suspend(() => {
    const current = phase

    return Phase.$is("Running")(current)
      ? Effect.asVoid(stopWith(current.state.turn.id, "overBudget"))
      : Effect.void
  })

  const settle = Effect.fnUntraced(function* ({
    before,
    phase: after,
    events,
    commands,
    withdrawn,
  }: ReturnType<typeof commit>) {
    const handedBack = Phase.$is("Stopping")(before) ? before.stop.handedBack : null

    const full = yield* Effect.forEach(
      events,
      (event) =>
        handedBack !== null && Predicate.isTagged(event, "TurnEnded")
          ? Deferred.await(handedBack).pipe(
              Effect.flatMap((steers) =>
                report(steers.length === 0 ? event : { ...event, steersNotTakenIn: steers }),
              ),
            )
          : report(event),
      { concurrency: 1 },
    )

    if (full.includes(true)) yield* stopOverBudget

    if (runningTurnOf(before) !== runningTurnOf(after)) yield* turnChanged(runningTurnOf(after))

    yield* Effect.forEach(withdrawn, withdraw, { concurrency: 1, discard: true })

    if (run !== undefined)
      yield* Effect.forEach(commands, (command) => run(command, offer), {
        concurrency: 1,
        discard: true,
      })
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

    return yield* new HostThreadError({
      message: "The Thread is still working on a Turn.",
      agentBusy: true,
    })
  })

  yield* options.events.pipe(
    Stream.runForEach(offer),
    Effect.catchCause((cause) => warn(`${options.harness} stopped`, cause)),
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
    isRunning: () => Phase.$is("Running")(phase),
    current: () => turnStateOf(phase),
    stopped: Effect.sync(() => Phase.$is("Exited")(phase)),
    steer: (steer: Steer) =>
      Effect.sync(() => {
        const steered = commit(Happening.Steer({ steer }))

        return steered.phase !== steered.before
      }),
    dropSteer: (id: string) => Effect.sync(() => void commit(Happening.Drop({ ids: [id] }))),
    stop: (turnId: string) =>
      stopWith(turnId, "you").pipe(
        Effect.flatMap((handedBack) =>
          handedBack === null
            ? Effect.sync(() => runningTurnOf(phase) === turnId)
            : Deferred.await(handedBack).pipe(Effect.as(true)),
        ),
      ),
    offer,
    begin: (turnId: string, message: TurnMessage) => onLoop(open(turnId, message)),
  }
})
