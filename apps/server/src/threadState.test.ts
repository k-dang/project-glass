import { assert, it } from "@effect/vitest"
import type { QueuedMessage, TurnEnding } from "@glass/contracts"
import { TurnCutOff, TurnDone, TurnFailed, TurnInterrupted, TurnStopped } from "@glass/contracts"
import { type ThreadState, type ThreadStep, stepThread } from "./threadState"

const message = (id: string): QueuedMessage => ({
  id,
  message: id,
  images: [],
  context: null,
  feedback: [],
})

const idle: ThreadState = { running: null, queued: [message("a"), message("b")] }

const busy: ThreadState = { ...idle, running: "turn" }

const unchanged: ThreadStep = { outcome: { type: "unchanged" }, writes: [] }

const startsQueued = (id: string): ThreadStep => ({
  outcome: { type: "started" },
  writes: [
    { type: "dequeue", queuedId: id },
    { type: "startTurn", message: message(id) },
  ],
})

it("advances the queue head only after Done and Failed, never for a Turn being stopped", () => {
  const endings: ReadonlyArray<readonly [TurnEnding, boolean]> = [
    [TurnDone.make({}), true],
    [TurnFailed.make({ reason: "boom" }), true],
    [TurnStopped.make({}), false],
    [TurnCutOff.make({}), false],
    [TurnInterrupted.make({}), false],
  ]

  for (const [ending, advances] of endings) {
    const ended = { type: "turnEnded", ending, requeued: [] } as const

    assert.deepStrictEqual(
      stepThread(idle, { ...ended, whileStopping: false }),
      advances ? startsQueued("a") : unchanged,
      ending._tag,
    )
    assert.deepStrictEqual(stepThread(idle, { ...ended, whileStopping: true }), unchanged)
  }
})

it("starts a Steer that came back only when nothing runs or waits and the agent can't have it", () => {
  const empty: ThreadState = { running: null, queued: [] }

  const returned = {
    type: "steerReturned",
    message: message("steer"),
    mayHaveArrived: false,
    lastEnding: TurnDone.make({}),
    whileStopping: false,
  } as const

  const queuedFirst: ThreadStep = {
    outcome: { type: "queued" },
    writes: [{ type: "prepend", messages: [message("steer")] }],
  }

  assert.deepStrictEqual(stepThread(empty, returned), {
    outcome: { type: "started" },
    writes: [{ type: "startTurn", message: message("steer") }],
  })

  for (const [state, change] of [
    [busy, {}],
    [idle, {}],
    [empty, { mayHaveArrived: true }],
    [empty, { whileStopping: true }],
    [empty, { lastEnding: TurnCutOff.make({}) }],
  ] as const)
    assert.deepStrictEqual(stepThread(state, { ...returned, ...change }), queuedFirst)
})

it("starts an idle-only Turn after the running Turn, and after Queued messages unless it goes ahead of them", () => {
  const idleOnly = message("idleOnly")
  const empty: ThreadState = { running: null, queued: [] }

  const step = (state: ThreadState, aheadOfQueued: boolean) =>
    stepThread(state, { type: "startIfIdle", message: idleOnly, aheadOfQueued })

  const held: ThreadStep = { outcome: { type: "busy" }, writes: [] }

  const starts: ThreadStep = {
    outcome: { type: "started" },
    writes: [{ type: "startTurn", message: idleOnly }],
  }

  assert.deepStrictEqual(step(busy, false), held)
  assert.deepStrictEqual(step(busy, true), held)
  assert.deepStrictEqual(step(idle, false), held)
  assert.deepStrictEqual(step(idle, true), starts)
  assert.deepStrictEqual(step(empty, false), starts)
})

it("starts a chosen Queued message when no Turn is running, and takes it out to Steer otherwise", () => {
  assert.deepStrictEqual(
    stepThread(busy, { type: "sendQueued", queuedId: "b", threadId: "thread" }),
    {
      outcome: { type: "steering", message: message("b") },
      writes: [{ type: "dequeue", queuedId: "b" }],
    },
  )
  assert.deepStrictEqual(
    stepThread(idle, { type: "sendQueued", queuedId: "b", threadId: "thread" }),
    startsQueued("b"),
  )
  assert.deepStrictEqual(
    stepThread(idle, { type: "sendQueued", queuedId: "x", threadId: "thread" }),
    unchanged,
  )
})
