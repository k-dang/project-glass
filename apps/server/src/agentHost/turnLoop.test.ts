import { assert, it } from "@effect/vitest"
import {
  type BackgroundWork,
  BackgroundWorkEnded,
  type TurnEnd,
  TurnEnded,
  type TurnMessage,
  TurnDone,
  TurnStopped,
} from "@glass/contracts"
import { Data, DateTime, Deferred, Effect, Predicate, Stream } from "effect"
import { Input, machine as piMachine } from "./piTurn"
import type { HostEvent, SteersNotTakenIn } from "./protocol"
import {
  advance,
  Happening,
  idle,
  overBudget,
  Phase,
  runTurns,
  type Steer,
  type Steering,
  type Stop,
  type TurnMachine,
} from "./turnLoop"

const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z")

type FakeInput = Data.TaggedEnum<{
  Run: {}
  End: {}
  Exit: {}
  Ended: { readonly work: BackgroundWork }
}>

const FakeInput = Data.taggedEnum<FakeInput>()

interface FakeState extends Steering {
  readonly message: TurnMessage
}

const ends = (input: FakeInput) => FakeInput.$is("End")(input) || FakeInput.$is("Exit")(input)

const machine: TurnMachine<FakeState, FakeInput, never> = {
  step: (state, input, now, stopping) =>
    state !== null && ends(input)
      ? {
          state: null,
          events: [
            TurnEnded.make({
              turnId: state.turn.id,
              ended: { at: now, ending: stopping ?? TurnDone.make({}) },
            }),
          ],
        }
      : { state, events: [] },
  begin: (turnId, message) => ({ turn: { id: turnId }, steers: [], message }),
  startsRun: FakeInput.$is("Run"),
  endsBackgroundWork: (input) => (FakeInput.$is("Ended")(input) ? input.work : null),
  exitInput: FakeInput.Exit(),
  stoppedReason: "The harness stopped.",
}

const message = { message: "Build it", images: [], context: null }

const steer = (id: string): Steer => ({ message: id, images: [], context: null, prompt: id, id })

const byYou: Stop = { by: "you" }

const through = (happenings: ReadonlyArray<Happening<FakeInput>>, from: Phase<FakeState> = idle) =>
  happenings.reduce<Phase<FakeState>>((phase, next) => advance(machine, phase, next).phase, from)

const begin = (turnId = "turn-1") => Happening.Begin({ turnId, message, at })

const take = (input: FakeInput) => Happening.Take({ input, at })

const exit = Happening.Exit({ at })

const stop = (turnId: string | null, how: Stop = byYou) => Happening.Stop({ turnId, stop: how })

const addSteer = (id: string) => Happening.Steer({ steer: steer(id) })

const stateOf = (phase: Phase<FakeState>) =>
  Phase.$is("Running")(phase) || Phase.$is("Stopping")(phase) ? phase.state : null

const endingOf = (phase: Phase<FakeState>, happening: Happening<FakeInput>) => {
  const [ended] = advance(machine, phase, happening).events

  return Predicate.isTagged(ended, "TurnEnded") ? ended.ended.ending : null
}

it("opens a Turn only while idle", () => {
  const running = through([begin()])

  assert.ok(Phase.$is("Running")(running))
  assert.strictEqual(advance(machine, running, begin("turn-2")).phase, running)

  const stopping = through([stop("turn-1")], running)
  assert.strictEqual(advance(machine, stopping, begin("turn-2")).phase, stopping)

  const exited = through([exit])
  assert.strictEqual(advance(machine, exited, begin("turn-2")).phase, exited)
})

it.effect("keeps the first stop of a Turn, from you or over the budget", () =>
  Effect.gen(function* () {
    const overTheBudget: Stop = {
      by: "overBudget",
      handedBack: yield* Deferred.make<SteersNotTakenIn>(),
    }

    const stopped = through([begin(), stop(null, overTheBudget)])

    assert.deepStrictEqual(Phase.$is("Stopping")(stopped) ? stopped.stop : null, overTheBudget)
    assert.strictEqual(advance(machine, stopped, stop("turn-1")).phase, stopped)
    assert.deepStrictEqual(endingOf(stopped, take(FakeInput.End())), overBudget)
  }),
)

it("stops only the Turn it names", () => {
  const running = through([begin()])

  assert.strictEqual(advance(machine, running, stop("turn-2")).phase, running)
  assert.deepStrictEqual(endingOf(through([stop("turn-1")], running), exit), TurnStopped.make({}))
})

it("takes a Steer only into a running Turn that isn't stopping", () => {
  const steering = through([begin(), addSteer("a")])

  assert.deepStrictEqual(stateOf(steering)?.steers, [steer("a")])

  for (const phase of [idle, through([stop("turn-1")], steering), through([exit])])
    assert.strictEqual(advance(machine, phase, addSteer("b")).phase, phase)
})

it("drops only the Steers it names from a stopping Turn", () => {
  const stopping = through([
    begin(),
    addSteer("a"),
    addSteer("b"),
    stop("turn-1"),
    Happening.Drop({ ids: ["b", "c"] }),
  ])

  assert.ok(Phase.$is("Stopping")(stopping))
  assert.deepStrictEqual(stateOf(stopping)?.steers, [steer("a")])
})

it("ends the running Turn when the harness exits, and takes nothing after", () => {
  const running = through([begin()])
  const exited = advance(machine, running, exit)

  assert.ok(Phase.$is("Exited")(exited.phase))
  assert.deepStrictEqual(endingOf(running, exit), TurnDone.make({}))
  assert.strictEqual(advance(machine, exited.phase, take(FakeInput.Run())).phase, exited.phase)
})

it("opens a Turn for background work that ended while idle, and forgets it when Glass opens one", () => {
  const work: BackgroundWork = { kind: "command", description: "npm test", outcome: "failed" }
  const waiting = through([take(FakeInput.Ended({ work }))])

  const started = advance(machine, waiting, take(FakeInput.Run()))
  const [opened] = started.events

  assert.deepStrictEqual(
    stateOf(started.phase)?.message.context,
    BackgroundWorkEnded.make({ work: [work] }),
  )
  assert.ok(Predicate.isTagged(opened, "TurnStarted"))

  const prompted = through([begin(), take(FakeInput.End()), take(FakeInput.Run())], waiting)

  assert.isNull(stateOf(prompted)?.message.context)
})

const noCancel = () => Effect.succeed({ steers: [], others: [] })

it.live(
  "ends a Turn stopped when Stop comes after the harness's ending but before Glass takes it",
  () =>
    Effect.gen(function* () {
      const busy = yield* Deferred.make<void>()
      const resume = yield* Deferred.make<void>()
      const ended = yield* Deferred.make<TurnEnd>()

      const turns = yield* runTurns({
        harness: "pi",
        machine: piMachine,
        events: Stream.never,
        turnChanged: () => Effect.void,
        cancel: noCancel,
        report: (event) =>
          Predicate.isTagged(event, "TurnEnded")
            ? Deferred.succeed(ended, event.ended).pipe(Effect.asVoid)
            : Deferred.succeed(busy, undefined).pipe(Effect.andThen(Deferred.await(resume))),
      })

      yield* turns.begin("turn-1", message)
      yield* turns.offer(
        Input.Event({
          event: { type: "tool_execution_start", toolCallId: "call-1", toolName: "bash", args: {} },
        }),
      )
      yield* Deferred.await(busy)

      yield* turns.offer(Input.Accepted({ turnId: "turn-1", handled: true }))
      assert.deepStrictEqual(yield* turns.stop("turn-1"), [])
      yield* Deferred.succeed(resume, undefined)

      assert.deepStrictEqual((yield* Deferred.await(ended)).ending, TurnStopped.make({}))
    }).pipe(Effect.scoped),
)

it.effect("hands back the cancelled Steers it still holds, once per Turn", () =>
  Effect.gen(function* () {
    let cancels = 0

    const turns = yield* runTurns({
      harness: "pi",
      machine: piMachine,
      events: Stream.never,
      report: () => Effect.void,
      turnChanged: () => Effect.void,
      cancel: () =>
        Effect.sync(() => {
          cancels += 1

          return { steers: ["b"], others: [{ message: "Then lint", images: [], context: null }] }
        }),
    })

    yield* turns.begin("turn-1", message)
    yield* turns.steer(steer("a"))
    yield* turns.steer(steer("b"))

    assert.isNull(yield* turns.stop("turn-2"))
    assert.deepStrictEqual(yield* turns.stop("turn-1"), [
      { message: "b", images: [], context: null },
      { message: "Then lint", images: [], context: null },
    ])
    assert.deepStrictEqual(yield* turns.stop("turn-1"), [])
    yield* turns.stopOverBudget
    assert.isFalse(yield* turns.steer(steer("c")))
    assert.equal(cancels, 1)
  }).pipe(Effect.scoped),
)

it.effect("ends a Turn stopped over the budget with the Steers its stop handed back", () =>
  Effect.gen(function* () {
    const ended = yield* Deferred.make<HostEvent>()
    const cancelling = yield* Deferred.make<void>()

    const turns = yield* runTurns({
      harness: "pi",
      machine: piMachine,
      events: Stream.never,
      report: (event) =>
        Predicate.isTagged(event, "TurnEnded")
          ? Deferred.succeed(ended, event).pipe(Effect.asVoid)
          : Effect.void,
      turnChanged: () => Effect.void,
      cancel: () =>
        Deferred.succeed(cancelling, undefined).pipe(Effect.as({ steers: ["a"], others: [] })),
    })

    yield* turns.begin("turn-1", message)
    yield* turns.steer(steer("a"))
    yield* turns.stopOverBudget
    yield* Deferred.await(cancelling)
    yield* turns.offer(Input.Accepted({ turnId: "turn-1", handled: true }))

    assert.deepInclude(yield* Deferred.await(ended), {
      turnId: "turn-1",
      steersNotTakenIn: [{ message: "a", images: [], context: null }],
    })
  }).pipe(Effect.scoped),
)

it.effect("opens a Turn with no message for a run the harness starts with no Turn open", () =>
  Effect.gen(function* () {
    const reported = yield* Deferred.make<HostEvent>()
    const changed = yield* Deferred.make<string | null>()

    const turns = yield* runTurns({
      harness: "pi",
      machine: piMachine,
      events: Stream.make(Input.Event({ event: { type: "agent_start" } })).pipe(
        Stream.concat(Stream.never),
      ),
      report: (event) => Deferred.succeed(reported, event).pipe(Effect.asVoid),
      turnChanged: (turnId) => Deferred.succeed(changed, turnId).pipe(Effect.asVoid),
      cancel: noCancel,
    })

    const started = yield* Deferred.await(reported)
    assert.ok(Predicate.isTagged(started, "TurnStarted"))
    assert.equal(started.message, "")
    assert.equal(yield* Deferred.await(changed), started.turnId)

    const refused = yield* turns.begin("turn-1", message).pipe(Effect.flip)

    assert.equal(refused.message, "The Thread is still working on a Turn.")
  }).pipe(Effect.scoped),
)
