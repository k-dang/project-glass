import { assert, it } from "@effect/vitest"
import { type IdleEvent, IdleRelease, startingIdleRelease, stepIdleRelease } from "./idleRelease"

const after = (events: ReadonlyArray<IdleEvent>, from = startingIdleRelease) =>
  events.reduce(
    (step, event) => stepIdleRelease(step.state, event),
    stepIdleRelease(from, { type: "touched" }),
  )

const turn = (running: boolean): IdleEvent => ({ type: "turnChanged", running })

const work = (working: boolean): IdleEvent => ({ type: "workingChanged", working })

const touched: IdleEvent = { type: "touched" }

const elapsed = (token: number): IdleEvent => ({ type: "elapsed", token })

it("arms once a started harness has no Turn and no background work", () => {
  assert.deepStrictEqual(after([]), {
    state: IdleRelease.Armed({ token: 1 }),
    effect: { type: "arm", token: 1 },
  })
})

it("disarms when a Turn or background work begins", () => {
  assert.deepStrictEqual(after([turn(true)]), {
    state: IdleRelease.Busy({ turn: true, working: false, armed: 1 }),
    effect: { type: "disarm" },
  })
  assert.deepStrictEqual(after([work(true)]), {
    state: IdleRelease.Busy({ turn: false, working: true, armed: 1 }),
    effect: { type: "disarm" },
  })
})

it("stays busy until both the Turn and the background work have ended", () => {
  assert.deepStrictEqual(after([turn(true), work(true), turn(false)]), {
    state: IdleRelease.Busy({ turn: false, working: true, armed: 1 }),
    effect: { type: "none" },
  })
  assert.deepStrictEqual(after([turn(true), work(true), turn(false), work(false)]), {
    state: IdleRelease.Armed({ token: 2 }),
    effect: { type: "arm", token: 2 },
  })
})

it("retires on the wait it armed last", () => {
  assert.deepStrictEqual(after([elapsed(1)]), {
    state: IdleRelease.Released(),
    effect: { type: "retire" },
  })
})

it("ignores a wait that a touch or a Turn replaced", () => {
  assert.deepStrictEqual(after([touched, elapsed(1)]), {
    state: IdleRelease.Armed({ token: 2 }),
    effect: { type: "none" },
  })
  assert.deepStrictEqual(after([turn(true), elapsed(1)]).effect, { type: "none" })
  assert.deepStrictEqual(
    after([turn(true), turn(false), elapsed(1)]).state,
    IdleRelease.Armed({ token: 2 }),
  )
})

it("does nothing once released", () => {
  assert.deepStrictEqual(after([elapsed(1), touched, turn(false), elapsed(1)]), {
    state: IdleRelease.Released(),
    effect: { type: "none" },
  })
})
