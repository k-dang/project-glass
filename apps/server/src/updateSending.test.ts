import { assert, it } from "@effect/vitest"
import {
  ChecksFailedEvent,
  type EventKind,
  MergeConflictEvent,
  PullRequestMergedEvent,
  PullRequestRef,
  PullRequestSubject,
  type PullRequestEvent,
  type Turn,
  TurnDone,
  TurnEnded,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Predicate, Stream } from "effect"
import { TestClock } from "effect/testing"
import { databaseWithAThread, subscriptionServices } from "../test/subscriptionStore"
import { until } from "../test/until"
import { EventLog } from "./EventLog"
import { recorded } from "./gitHubEvents"
import { GlobalChat } from "./GlobalChat"
import { Issues } from "./Issues"
import { Subscriptions } from "./Subscriptions"
import { Threads } from "./Threads"
import { ThreadStandings } from "./ThreadStandings"
import { ThreadTurns } from "./ThreadTurns"
import { ToDos } from "./ToDos"
import { Transcripts } from "./Transcripts"
import { Updates } from "./Updates"

const services = Updates.pipe(
  Layer.provide(
    Layer.unwrap(Effect.map(ThreadTurns, ({ whenIdle }) => Layer.mock(Threads)({ whenIdle }))),
  ),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(GlobalChat)({ id: "global-chat" }),
      Layer.mock(ThreadStandings)({
        isSettled: () => Effect.succeed(false),
        watchSettled: () => Stream.empty,
      }),
      Issues.layer,
    ),
  ),
  Layer.provideMerge(ThreadTurns.layer),
  Layer.provide(Layer.mock(ToDos)({})),
  Layer.provideMerge(subscriptionServices),
)

const greeter = (number: number) =>
  new PullRequestRef({ owner: "glass-demo", repo: "greeter", number })

const checksFailed = (number: number, run = 1) =>
  ChecksFailedEvent.make({
    pullRequest: greeter(number),
    head: "h1",
    checks: [{ name: "lint", url: `https://ci.test/lint/${run}` }],
  })

const told = ({ message, context }: Turn) =>
  Predicate.isTagged(context, "Update")
    ? context.subscriptions.map(({ note, events }) => [note, ...events.map(({ event }) => event)])
    : message

const sending = Effect.gen(function* () {
  const running = yield* Layer.build(
    services.pipe(Layer.provide(Layer.succeedContext(yield* databaseWithAThread))),
  )

  const subscriptions = Context.get(running, Subscriptions)
  const eventLog = Context.get(running, EventLog)
  const transcripts = Context.get(running, Transcripts)
  const threadTurns = Context.get(running, ThreadTurns)

  const turns = (threadId: string) =>
    transcripts.read(threadId).pipe(Effect.map((transcript) => transcript.turns))

  const send = (threadId: string, message: string) =>
    threadTurns.send(threadId, { message, images: [], context: null })

  const endTurn = Effect.fnUntraced(function* (threadId: string) {
    const turnId = yield* transcripts.runningTurn(threadId)

    yield* transcripts.save(threadId, [
      TurnEnded.make({
        turnId: turnId!,
        ended: { at: yield* DateTime.now, ending: TurnDone.make({}) },
      }),
    ])
  })

  const subscribe = Effect.fnUntraced(function* (
    threadId: string,
    number: number,
    kind: EventKind,
  ) {
    const [first] = yield* turns(threadId)

    return yield* subscriptions.subscribe(
      threadId,
      { threadId, turnId: first!.id },
      {
        subject: Effect.succeed(PullRequestSubject.make({ pullRequest: greeter(number) })),
        kinds: [kind],
        note: `PR ${number}`,
      },
    )
  })

  const record = (...events: ReadonlyArray<PullRequestEvent>) =>
    eventLog.record("github", recorded(events))

  const toldIn = (threadId: string) =>
    turns(threadId).pipe(Effect.map((all) => all.slice(1).map(told)))

  return {
    send,
    endTurn,
    record,
    told: toldIn,
    subscribedThread: Effect.fnUntraced(function* (
      threadId: string,
      asked: ReadonlyArray<readonly [number: number, kind: EventKind]>,
    ) {
      yield* send(threadId, "Look after these")

      for (const [number, kind] of asked) {
        yield* TestClock.adjust("1 second")
        yield* subscribe(threadId, number, kind)
      }

      yield* endTurn(threadId)
    }),
    updateStarted: (threadId: string) =>
      until(
        subscriptions.changes.pipe(Stream.mapEffect(() => turns(threadId))),
        (all) => {
          const last = all.at(-1)

          return last?.ended === null && Predicate.isTagged(last.context, "Update")
        },
        `an Update to start in ${threadId}`,
      ),
    toldOnceConsidered: Effect.fnUntraced(function* (threadId: string, held: PullRequestEvent) {
      const unasked = yield* subscribe(threadId, 99, "MergeConflict")
      yield* record(held, checksFailed(99))
      const latest = yield* eventLog.latestId

      yield* until(
        subscriptions.changes.pipe(Stream.mapEffect(() => subscriptions.states(threadId))),
        (states) =>
          states.some(
            ({ id, deliveredThrough }) => id === unasked.id && deliveredThrough === latest,
          ),
        `${threadId} to consider the last Events`,
      )

      return yield* toldIn(threadId)
    }),
    allEnded: until(
      subscriptions.changes.pipe(Stream.mapEffect(() => subscriptions.subscribers)),
      (subscribers) => subscribers.length === 0,
      "every Subscription to end",
    ),
  }
})

it.effect("covers every Subscription of the Thread with something it asked for in one Update", () =>
  Effect.gen(function* () {
    const s = yield* sending
    yield* s.subscribedThread("thread", [
      [7, "ChecksFailed"],
      [8, "MergeConflict"],
      [9, "MergeConflict"],
    ])
    const conflict = MergeConflictEvent.make({ pullRequest: greeter(8), base: "b0" })

    yield* s.record(checksFailed(7), checksFailed(8), conflict, checksFailed(9))
    yield* s.updateStarted("thread")

    assert.deepStrictEqual(yield* s.told("thread"), [
      [
        ["PR 7", checksFailed(7)],
        ["PR 8", conflict],
      ],
    ])
  }),
)

it.effect(
  "tells a Thread that its PR merged and ends the Subscription, and ends one that didn't ask without a word",
  () =>
    Effect.gen(function* () {
      const s = yield* sending
      yield* s.subscribedThread("asked", [[7, "PullRequestMerged"]])
      yield* s.subscribedThread("quiet", [[7, "ChecksFailed"]])

      const merged = PullRequestMergedEvent.make({
        pullRequest: greeter(7),
        mergedAt: DateTime.makeUnsafe("2026-11-20T00:00:00Z"),
      })

      yield* s.record(merged)
      yield* s.allEnded

      assert.deepStrictEqual(yield* s.told("asked"), [[["PR 7", merged]]])
      assert.deepStrictEqual(yield* s.told("quiet"), [])
    }),
)

it.effect(
  "gives up after three Updates in a row, and tells what it held back once the user sends a message",
  () =>
    Effect.gen(function* () {
      const s = yield* sending
      yield* s.subscribedThread("thread", [[7, "ChecksFailed"]])

      for (const run of [1, 2, 3]) {
        yield* s.record(checksFailed(7, run))
        yield* s.updateStarted("thread")
        yield* s.endTurn("thread")
      }

      const gaveUp = yield* s.toldOnceConsidered("thread", checksFailed(7, 4))

      yield* s.send("thread", "Pin the linter instead")
      yield* s.endTurn("thread")
      yield* s.updateStarted("thread")

      const threeUpdates = [1, 2, 3].map((run) => [["PR 7", checksFailed(7, run)]])

      assert.deepStrictEqual(gaveUp, threeUpdates)
      assert.deepStrictEqual(yield* s.told("thread"), [
        ...threeUpdates,
        "Pin the linter instead",
        [["PR 7", checksFailed(7, 4)]],
      ])
    }),
)

it.effect("runs three Updates at once, and starts the next when one ends", () =>
  Effect.gen(function* () {
    const s = yield* sending

    for (const number of [1, 2, 3, 4])
      yield* s.subscribedThread(`thread-${number}`, [[number, "ChecksFailed"]])

    yield* s.record(checksFailed(1), checksFailed(2), checksFailed(3))

    for (const number of [1, 2, 3]) yield* s.updateStarted(`thread-${number}`)

    const waited = yield* s.toldOnceConsidered("thread-4", checksFailed(4))

    yield* s.endTurn("thread-1")
    yield* s.updateStarted("thread-4")

    assert.deepStrictEqual(waited, [])
    assert.deepStrictEqual(yield* s.told("thread-4"), [[["PR 4", checksFailed(4)]]])
  }),
)
