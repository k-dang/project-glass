import { assert, it } from "@effect/vitest"
import {
  type BackgroundWork,
  BackgroundWorkEnded,
  TurnEnded,
  type TurnMessage,
  TurnDone,
  TurnStopped,
} from "@glass/contracts"
import { Data, DateTime, Deferred, Effect, Predicate } from "effect"
import type { SteersNotTakenIn } from "./protocol"
import type { RequestInputs } from "./requests"
import { permissionRequest } from "./toolCalls"
import {
  advance,
  Happening,
  idle,
  overBudget,
  Phase,
  type Steer,
  type Steering,
  type Stop,
  type TurnMachine,
  turnStateOf,
} from "./turnPhase"
import { asWritten } from "../prompt"

const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z")

type FakeInput = Data.TaggedEnum<
  RequestInputs & {
    Run: {}
    End: {}
    Exit: {}
    Ended: { readonly work: BackgroundWork }
  }
>

const FakeInput = Data.taggedEnum<FakeInput>()

interface FakeState extends Steering {
  readonly message: TurnMessage
}

const ends = (input: FakeInput) => FakeInput.$is("End")(input) || FakeInput.$is("Exit")(input)

const machine: TurnMachine<FakeState, FakeInput, never> = {
  step: (state, input, now, stopping) => {
    if (state !== null && FakeInput.$is("Asked")(input))
      return {
        state: { ...state, turn: { ...state.turn, parts: [...state.turn.parts, input.part] } },
        events: [],
      }

    return state !== null && ends(input)
      ? {
          state: null,
          events: [
            TurnEnded.make({
              turnId: state.turn.id,
              ended: { at: now, ending: stopping ?? TurnDone.make({}) },
            }),
          ],
        }
      : { state, events: [] }
  },
  begin: (turnId, message) => ({ turn: { id: turnId, parts: [] }, steers: [], message }),
  startsRun: FakeInput.$is("Run"),
  endsBackgroundWork: (input) => (FakeInput.$is("Ended")(input) ? input.work : null),
  exitInput: FakeInput.Exit(),
  stoppedReason: "The harness stopped.",
}

const message = { message: "Build it", images: [], context: null }

const steer = (id: string): Steer => ({
  message: id,
  images: [],
  context: null,
  prompt: asWritten(id),
  id,
})

const byYou: Stop = { by: "you", handedBack: Deferred.makeUnsafe<SteersNotTakenIn>() }

const through = (happenings: ReadonlyArray<Happening<FakeInput>>, from: Phase<FakeState> = idle) =>
  happenings.reduce<Phase<FakeState>>((phase, next) => advance(machine, phase, next).phase, from)

const begin = (turnId = "turn-1") => Happening.Begin({ turnId, message, at })

const take = (input: FakeInput) => Happening.Take({ input, at })

const exit = Happening.Exit({ at })

const stop = (turnId: string, how: Stop = byYou) => Happening.Stop({ turnId, stop: how })

const addSteer = (id: string) => Happening.Steer({ steer: steer(id) })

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

    const stopped = through([begin(), stop("turn-1", overTheBudget)])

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

  assert.deepStrictEqual(turnStateOf(steering)?.steers, [steer("a")])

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
  assert.deepStrictEqual(turnStateOf(stopping)?.steers, [steer("a")])
})

it("ends the running Turn when the harness exits, and takes nothing after", () => {
  const running = through([begin()])
  const exited = advance(machine, running, exit)

  assert.ok(Phase.$is("Exited")(exited.phase))
  assert.deepStrictEqual(endingOf(running, exit), TurnDone.make({}))
  assert.strictEqual(advance(machine, exited.phase, take(FakeInput.Run())).phase, exited.phase)
})

it("withdraws a request that arrives while no Turn runs or still waits when its Turn ends", () => {
  const ask = (id: string) =>
    take(FakeInput.Asked({ part: permissionRequest(id, "Bash", { command: "ls" }) }))

  const withdrawn = (phase: Phase<FakeState>, happening: Happening<FakeInput>) =>
    advance(machine, phase, happening).withdrawn

  const waiting = through([begin(), ask("first")])

  assert.deepStrictEqual(withdrawn(through([begin()]), ask("first")), [])
  assert.deepStrictEqual(withdrawn(waiting, take(FakeInput.End())), ["first"])
  assert.deepStrictEqual(withdrawn(waiting, exit), ["first"])

  for (const phase of [idle, through([stop("turn-1")], waiting)]) {
    assert.deepStrictEqual(withdrawn(phase, ask("late")), ["late"])
    assert.strictEqual(advance(machine, phase, ask("late")).phase, phase)
  }
})

it("opens a Turn for background work that ended while idle, and forgets it when Glass opens one", () => {
  const work: BackgroundWork = { kind: "command", description: "npm test", outcome: "failed" }
  const waiting = through([take(FakeInput.Ended({ work }))])

  const started = advance(machine, waiting, take(FakeInput.Run()))
  const [opened] = started.events

  assert.deepStrictEqual(
    turnStateOf(started.phase)?.message.context,
    BackgroundWorkEnded.make({ work: [work] }),
  )
  assert.ok(Predicate.isTagged(opened, "TurnStarted"))

  const prompted = through([begin(), take(FakeInput.End()), take(FakeInput.Run())], waiting)

  assert.isNull(turnStateOf(prompted)?.message.context)
})
