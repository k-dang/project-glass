import { assert, it } from "@effect/vitest"
import {
  ChecksFailedEvent,
  type EventKind,
  IssueInProgress,
  type IssueReview,
  LineNote,
  MergeConflictEvent,
  PullRequestMergedEvent,
  PullRequestRef,
  PullRequestSubject,
  type PullRequestEvent,
  Revision,
  type Turn,
  TurnDone,
  TurnEnded,
} from "@glass/contracts"
import { Context, DateTime, Effect, Exit, Layer, Predicate, Scope, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { databaseWithAThread, subscriptionServices } from "../test/subscriptionStore"
import { cutOffIn } from "../test/threadsFixture"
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
    ),
  ),
  Layer.provideMerge(Issues.layer),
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

const reviewsIn = (turn: Turn) =>
  Predicate.isTagged(turn.context, "Update") ? (turn.context.mergeReviews ?? []) : []

const told = ({ message, context }: Turn) =>
  Predicate.isTagged(context, "Update")
    ? context.subscriptions.map(({ note, events }) => [note, ...events.map(({ event }) => event)])
    : message

type Database = Effect.Success<typeof databaseWithAThread>

const sendingOn = Effect.fnUntraced(function* (database: Database) {
  const running = yield* Layer.build(services.pipe(Layer.provide(Layer.succeedContext(database))))

  const issues = Context.get(running, Issues)
  const subscriptions = Context.get(running, Subscriptions)
  const eventLog = Context.get(running, EventLog)
  const transcripts = Context.get(running, Transcripts)
  const threadTurns = Context.get(running, ThreadTurns)

  const turns = (threadId: string) =>
    transcripts.read(threadId).pipe(Effect.map((transcript) => transcript.turns))

  const send = (threadId: string, message: string, attached?: Pick<Turn, "images" | "feedback">) =>
    threadTurns.send(
      threadId,
      { message, images: attached?.images ?? [], context: null },
      attached && Effect.succeed(attached.feedback),
    )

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

  const lose = Effect.fnUntraced(function* (threadId: string) {
    const turnId = yield* transcripts.runningTurn(threadId)

    yield* transcripts.advance(threadId, turnId!, { type: "handOver" })
    yield* transcripts.advanceThreads([threadId], { type: "notOnHost" })
  })

  const considered = Effect.fnUntraced(function* (threadId: string) {
    yield* record(checksFailed(99))
    const latest = yield* eventLog.latestId

    yield* until(
      subscriptions.changes.pipe(Stream.mapEffect(() => subscriptions.states(threadId))),
      (states) => states.some(({ deliveredThrough }) => deliveredThrough === latest),
      `${threadId} to consider the last Event`,
    )

    return yield* turns(threadId)
  })

  return {
    send,
    endTurn,
    record,
    turns,
    lose,
    stop: Effect.fnUntraced(function* (threadId: string) {
      yield* transcripts.advance(threadId, (yield* transcripts.runningTurn(threadId))!, {
        type: "stop",
      })
    }),
    quitBeforeHandOver: (threadId: string) =>
      transcripts.advanceThreads([threadId], { type: "glassRestarted" }),
    mergeChanged: Effect.fnUntraced(function* (leadId: string, merge: IssueReview) {
      const issue = yield* issues.file(leadId, {
        title: "Greet in French",
        description: "Say bonjour.",
      })

      yield* issues.requestReview(issue, merge)

      return issue.number
    }),
    resume: (leadId: string, number: number) =>
      issues.stand(leadId, number, IssueInProgress.make({})),
    woken: (threadId: string) =>
      until(
        transcripts.watch(threadId).pipe(Stream.mapEffect(() => turns(threadId))),
        (all) => all.at(-1)?.ended === null && cutOffIn(all.at(-1)) !== undefined,
        `Glass to wake ${threadId}`,
      ).pipe(Effect.map((all) => all.at(-1)!)),
    considered,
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
      yield* subscribe(threadId, 99, "MergeConflict")
      yield* record(held)

      return (yield* considered(threadId)).slice(1).map(told)
    }),
    allEnded: until(
      subscriptions.changes.pipe(Stream.mapEffect(() => subscriptions.subscribers)),
      (subscribers) => subscribers.length === 0,
      "every Subscription to end",
    ),
  }
})

const sending = Effect.flatMap(databaseWithAThread, sendingOn)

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

const withALead = Effect.gen(function* () {
  const database = yield* databaseWithAThread

  yield* SqlClient.SqlClient.pipe(
    Effect.flatMap(
      (sql) => sql`INSERT INTO lead ${sql.insert({ thread_id: "thread", mark: "compass" })}`,
    ),
    Effect.provide(database),
  )

  const launch = Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope)
    const s = yield* sendingOn(database).pipe(Scope.provide(scope))

    return { ...s, quit: Scope.close(scope, Exit.void) }
  })

  return { launch }
})

const attached: Pick<Turn, "images" | "feedback"> = {
  images: [{ mediaType: "image/png", data: "aGk=" }],
  feedback: [
    new LineNote({
      id: "note",
      path: "src/parse.ts",
      side: "new",
      start: 3,
      end: 3,
      code: "parse()",
      changesId: "read",
      text: "Rename this",
    }),
  ],
}

const fromUser = (text: string) => ({ text, sender: null })

it.effect(
  "wakes a Lead once after its Update is cut off, telling it the Events and the merge review again with what came since",
  () =>
    Effect.gen(function* () {
      const s = yield* (yield* withALead).launch
      yield* s.subscribedThread("thread", [
        [7, "ChecksFailed"],
        [8, "PullRequestMerged"],
        [99, "MergeConflict"],
      ])

      const merged = PullRequestMergedEvent.make({
        pullRequest: greeter(8),
        mergedAt: DateTime.makeUnsafe("2026-11-20T00:00:00Z"),
      })

      const merge = {
        pullRequest: greeter(9),
        revision: new Revision({ base: "b0", head: "h9" }),
      }

      const undecided = yield* s.mergeChanged("thread", merge)
      const decided = yield* s.mergeChanged("thread", { ...merge, pullRequest: greeter(10) })
      yield* s.record(checksFailed(7), merged)
      yield* s.updateStarted("thread")
      yield* s.resume("thread", decided)
      yield* s.record(checksFailed(7, 2))
      yield* s.lose("thread")

      const woken = yield* s.woken("thread")
      yield* s.endTurn("thread")
      const after = yield* s.considered("thread")

      assert.deepStrictEqual(cutOffIn(woken), { inARow: 1, messages: [] })
      assert.deepStrictEqual(told(woken), [
        ["PR 7", checksFailed(7), checksFailed(7, 2)],
        ["PR 8", merged],
      ])
      assert.deepStrictEqual(reviewsIn(woken), [{ number: undecided, ...merge }])
      assert.strictEqual(after.at(-1)?.id, woken.id)
    }),
)

it.effect(
  "gives a Lead back the message Glass quit before handing over, ahead of the Queued messages",
  () =>
    Effect.gen(function* () {
      const { launch } = yield* withALead
      const before = yield* launch
      yield* before.subscribedThread("thread", [[99, "MergeConflict"]])
      yield* before.send("thread", "Ship the parser", attached)
      yield* before.send("thread", "Then tidy up")
      yield* before.quit

      const s = yield* launch
      yield* s.quitBeforeHandOver("thread")
      const woken = yield* s.woken("thread")
      yield* s.endTurn("thread")
      yield* s.endTurn("thread")
      const turns = yield* s.considered("thread")

      assert.deepStrictEqual(cutOffIn(woken)?.messages, [fromUser("Ship the parser")])
      assert.deepStrictEqual({ images: woken.images, feedback: woken.feedback }, attached)
      assert.deepStrictEqual(
        turns.slice(1).map(({ message }) => message),
        ["Ship the parser", "", "Then tidy up"],
      )
    }),
)

it.effect(
  "stops waking a Lead that loses its agent each time, also across restarts, and tells what it missed once the user writes",
  () =>
    Effect.gen(function* () {
      const { launch } = yield* withALead
      const first = yield* launch
      yield* first.subscribedThread("thread", [
        [7, "ChecksFailed"],
        [99, "MergeConflict"],
      ])
      yield* first.record(checksFailed(7))
      yield* first.updateStarted("thread")
      yield* first.lose("thread")
      yield* first.woken("thread")
      yield* first.quit

      const s = yield* launch
      yield* s.lose("thread")
      yield* s.woken("thread")
      yield* s.lose("thread")
      yield* s.woken("thread")
      yield* s.lose("thread")
      const gaveUp = yield* s.considered("thread")

      yield* s.send("thread", "Try again")
      yield* s.endTurn("thread")
      const woken = yield* s.woken("thread")

      assert.deepStrictEqual(
        gaveUp.slice(1).map((turn) => [cutOffIn(turn)?.inARow, turn.ended?.ending._tag]),
        [undefined, 1, 2, 3].map((inARow) => [inARow, "CutOff"]),
      )
      assert.deepStrictEqual(told(woken), [["PR 7", checksFailed(7)]])
      assert.deepStrictEqual(cutOffIn(woken), { inARow: 1, messages: [] })
    }),
)

it.effect("wakes neither a Lead the user stopped nor a Thread that isn't a Lead", () =>
  Effect.gen(function* () {
    const lead = yield* (yield* withALead).launch
    yield* lead.subscribedThread("thread", [[99, "MergeConflict"]])
    yield* lead.send("thread", "Ship the parser")
    yield* lead.stop("thread")

    const other = yield* sending
    yield* other.subscribedThread("thread", [[99, "MergeConflict"]])
    yield* other.send("thread", "Ship the parser")
    yield* other.lose("thread")

    assert.lengthOf(yield* lead.considered("thread"), 2)
    assert.lengthOf(yield* other.considered("thread"), 2)
  }),
)
