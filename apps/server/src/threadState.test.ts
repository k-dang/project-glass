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

const failed = TurnFailed.make({ reason: "boom" })

it("advances the queue head after Done, and after Failed only once the Thread switched harness", () => {
  const endings: ReadonlyArray<
    readonly [TurnEnding, { readonly sameHarness: boolean; readonly switched: boolean }]
  > = [
    [TurnDone.make({}), { sameHarness: true, switched: true }],
    [failed, { sameHarness: false, switched: true }],
    [TurnStopped.make({}), { sameHarness: false, switched: false }],
    [TurnCutOff.make({}), { sameHarness: false, switched: false }],
    [TurnInterrupted.make({}), { sameHarness: false, switched: false }],
  ]

  for (const [ending, { sameHarness, switched }] of endings)
    for (const [switchedHarness, advances] of [
      [false, sameHarness],
      [true, switched],
    ] as const) {
      const ended = { type: "turnEnded", ending, requeued: [], switchedHarness } as const

      assert.deepStrictEqual(
        stepThread(idle, { ...ended, whileStopping: false }),
        advances ? startsQueued("a") : unchanged,
        `${ending._tag}, switched: ${switchedHarness}`,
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
    switchedHarness: false,
  } as const

  const queuedFirst: ThreadStep = {
    outcome: { type: "queued" },
    writes: [{ type: "prepend", messages: [message("steer")] }],
  }

  for (const change of [{}, { lastEnding: failed, switchedHarness: true }])
    assert.deepStrictEqual(stepThread(empty, { ...returned, ...change }), {
      outcome: { type: "started" },
      writes: [{ type: "startTurn", message: message("steer") }],
    })

  for (const [state, change] of [
    [busy, {}],
    [idle, {}],
    [empty, { mayHaveArrived: true }],
    [empty, { whileStopping: true }],
    [empty, { lastEnding: TurnCutOff.make({}) }],
    [empty, { lastEnding: failed }],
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
  assert.deepStrictEqual(stepThread(busy, { type: "sendQueued", queuedId: "b" }), {
    outcome: { type: "steering", message: message("b") },
    writes: [{ type: "dequeue", queuedId: "b" }],
  })
  assert.deepStrictEqual(stepThread(idle, { type: "sendQueued", queuedId: "b" }), startsQueued("b"))
  assert.deepStrictEqual(stepThread(idle, { type: "sendQueued", queuedId: "x" }), unchanged)
})
