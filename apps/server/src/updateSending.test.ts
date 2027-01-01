import { assert, it } from "@effect/vitest"
import {
  ChecksFailedEvent,
  type EventKind,
  LineNote,
  MergeConflictEvent,
  PullRequestMergedEvent,
  PullRequestRef,
  PullRequestSubject,
  type PullRequestEvent,
  type Turn,
  TurnDone,
  TurnEnded,
  TurnStarted,
} from "@glass/contracts"
import { Context, DateTime, Effect, Exit, Layer, Predicate, Scope, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { databaseWithAThread, subscriptionServices } from "../test/subscriptionStore"
import { cutOffIn } from "../test/threadsFixture"
import { until } from "../test/until"
import { randomUUID } from "node:crypto"
import { EventLog } from "./EventLog"
import { recorded } from "./gitHubEvents"
import { Subscriptions } from "./Subscriptions"
import { Threads } from "./Threads"
import { ThreadStandings } from "./ThreadStandings"
import { ThreadTurns } from "./ThreadTurns"
import { ToDos } from "./ToDos"
import { Transcripts } from "./Transcripts"
import { Updates } from "./Updates"

const settled = new Set<string>()

const settledLeads = new Set<string>()

const services = Updates.pipe(
  Layer.provide(
    Layer.unwrap(
      Effect.map(ThreadTurns, ({ whenIdle }) =>
        Layer.mock(Threads)({
          whenIdle,
          isSettledLead: (threadId) => Effect.sync(() => settledLeads.has(threadId)),
        }),
      ),
    ),
  ),
  Layer.provide(
    Layer.mock(ThreadStandings)({
      isSettled: (threadId) => Effect.sync(() => settled.has(threadId)),
      watchSettled: () => Stream.empty,
    }),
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

type Database = Effect.Success<typeof databaseWithAThread>

const sendingOn = Effect.fnUntraced(function* (database: Database) {
  const running = yield* Layer.build(services.pipe(Layer.provide(Layer.succeedContext(database))))

  const subscriptions = Context.get(running, Subscriptions)
  const eventLog = Context.get(running, EventLog)
  const transcripts = Context.get(running, Transcripts)
  const threadTurns = Context.get(running, ThreadTurns)

  const turns = (threadId: string) =>
    transcripts.read(threadId).pipe(Effect.map((transcript) => transcript.turns))

  const watched = (threadId: string) =>
    transcripts.watch(threadId).pipe(Stream.mapEffect(() => turns(threadId)))

  const send = (threadId: string, message: string, attached?: Pick<Turn, "images" | "feedback">) =>
    threadTurns.send(
      threadId,
      { message, images: attached?.images ?? [], context: null },
      attached && Effect.succeed(attached.feedback),
    )

  const hostEnds = Effect.fnUntraced(function* (threadId: string, turnId: string) {
    yield* transcripts.save(threadId, [
      TurnEnded.make({
        turnId,
        ended: { at: yield* DateTime.now, ending: TurnDone.make({}) },
      }),
    ])
  })

  const endTurn = Effect.fnUntraced(function* (threadId: string) {
    yield* hostEnds(threadId, (yield* transcripts.runningTurn(threadId))!)
  })

  const subscribe = Effect.fnUntraced(function* (
    threadId: string,
    number: number,
    kind: EventKind,
  ) {
    const [first] = yield* turns(threadId)

    return yield* subscriptions.subscribe(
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

    yield* transcripts.advance(threadId, turnId!, {
      type: "handOver",
      ranOn: { harness: "pi", model: null },
    })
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
    hostEnds,
    endTurn,
    record,
    turns,
    lose,
    stop: Effect.fnUntraced(function* (threadId: string) {
      yield* transcripts.advance(threadId, (yield* transcripts.runningTurn(threadId))!, {
        type: "stop",
      })
    }),
    agentStartsItsOwnTurn: Effect.fnUntraced(function* (threadId: string) {
      yield* transcripts.save(threadId, [
        TurnStarted.make({
          turnId: randomUUID(),
          message: "",
          images: [],
          context: null,
          feedback: [],
          sentAt: yield* DateTime.now,
        }),
      ])
    }),
    refuseAsBusy: Effect.fnUntraced(function* (threadId: string) {
      const turnId = yield* transcripts.runningTurn(threadId)

      yield* transcripts.advance(threadId, turnId!, {
        type: "handOver",
        ranOn: { harness: "pi", model: null },
      })
      yield* transcripts.advance(threadId, turnId!, { type: "busy" })
    }),
    quitBeforeHandOver: (threadId: string) =>
      transcripts.advanceThreads([threadId], { type: "glassRestarted" }),
    woken: (threadId: string) =>
      until(
        watched(threadId),
        (all) => all.at(-1)?.ended === null && cutOffIn(all.at(-1)) !== undefined,
        `Glass to wake ${threadId}`,
      ).pipe(Effect.map((all) => all.at(-1)!)),
    considered,
    owedSubscribers: transcripts.owedSubscribers,
    watched,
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
        watched(threadId),
        (all) => {
          const last = all.at(-1)

          return last?.ended === null && Predicate.isTagged(last.context, "Update")
        },
        `an Update to start in ${threadId}`,
      ),
    allEnded: until(
      subscriptions.changes.pipe(Stream.mapEffect(() => subscriptions.subscribers)),
      (subscribers) => subscribers.length === 0,
      "every Subscription to end",
    ),
  }
})

const sending = Effect.flatMap(databaseWithAThread, sendingOn)

const mergedPullRequest = (number: number) =>
  PullRequestMergedEvent.make({
    pullRequest: greeter(number),
    mergedAt: DateTime.makeUnsafe("2026-11-20T00:00:00Z"),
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

      const merged = mergedPullRequest(7)

      yield* s.record(merged)
      yield* s.allEnded

      assert.deepStrictEqual(yield* s.told("asked"), [[["PR 7", merged]]])
      assert.deepStrictEqual(yield* s.told("quiet"), [])
    }),
)

it.effect(
  "stops following a PR with the third Update in a row, saying so, and stays quiet after a message",
  () =>
    Effect.gen(function* () {
      const s = yield* sending
      yield* s.subscribedThread("thread", [
        [7, "ChecksFailed"],
        [99, "MergeConflict"],
      ])

      for (const run of [1, 2, 3]) {
        yield* s.record(checksFailed(7, run))
        yield* s.updateStarted("thread")
        yield* s.endTurn("thread")
      }

      yield* s.send("thread", "Pin the linter instead")
      yield* s.endTurn("thread")
      yield* s.record(checksFailed(7, 4))
      const turns = yield* s.considered("thread")

      assert.deepStrictEqual(yield* s.told("thread"), [
        ...[1, 2, 3].map((run) => [["PR 7", checksFailed(7, run)]]),
        "Pin the linter instead",
      ])
      assert.deepStrictEqual(
        turns.flatMap(({ context }) =>
          Predicate.isTagged(context, "Update")
            ? context.subscriptions.map(({ gaveUp }) => gaveUp)
            : [],
        ),
        [undefined, undefined, true],
      )
    }),
)

it.effect("runs three Updates at once, and starts the next when one ends", () =>
  Effect.gen(function* () {
    const s = yield* sending

    for (const number of [1, 2, 3, 4])
      yield* s.subscribedThread(`thread-${number}`, [
        [number, "ChecksFailed"],
        [99, "MergeConflict"],
      ])

    yield* s.record(checksFailed(1), checksFailed(2), checksFailed(3))

    for (const number of [1, 2, 3]) yield* s.updateStarted(`thread-${number}`)

    yield* s.record(checksFailed(4))
    yield* s.considered("thread-4")
    const waited = yield* s.told("thread-4")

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
  "wakes a Lead once after its Update is cut off, telling it the Events again with what came since",
  () =>
    Effect.gen(function* () {
      const s = yield* (yield* withALead).launch
      yield* s.subscribedThread("thread", [
        [7, "ChecksFailed"],
        [8, "PullRequestMerged"],
        [99, "MergeConflict"],
      ])

      const merged = mergedPullRequest(8)

      yield* s.record(checksFailed(7), merged)
      yield* s.updateStarted("thread")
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
      assert.strictEqual(after.at(-1)?.id, woken.id)
    }),
)

it.effect(
  "wakes a Settled Lead for neither a lost Turn nor an Event, and ends what it follows",
  () =>
    Effect.gen(function* () {
      const s = yield* (yield* withALead).launch
      yield* s.subscribedThread("thread", [[7, "PullRequestMerged"]])
      yield* s.send("thread", "Ship the parser")
      yield* Effect.acquireRelease(
        Effect.sync(() => settledLeads.add("thread")),
        () => Effect.sync(() => settledLeads.delete("thread")),
      )
      yield* s.lose("thread")
      yield* s.record(mergedPullRequest(7))
      yield* s.allEnded

      assert.lengthOf(yield* s.turns("thread"), 2)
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

const kinds: ReadonlyArray<
  readonly [string, Effect.Effect<Effect.Success<typeof sending>, unknown, Scope.Scope>]
> = [
  ["a Thread", sending],
  ["a Lead", Effect.flatMap(withALead, ({ launch }) => launch)],
]

for (const [subscriber, launch] of kinds) {
  it.effect(
    `tells ${subscriber} an Update its agent's own Turn displaced again, with what came since`,
    () =>
      Effect.gen(function* () {
        const s = yield* launch
        yield* s.subscribedThread("thread", [
          [7, "ChecksFailed"],
          [8, "PullRequestMerged"],
        ])

        yield* s.record(checksFailed(7), mergedPullRequest(8))
        yield* s.updateStarted("thread")
        yield* s.agentStartsItsOwnTurn("thread")
        yield* s.record(checksFailed(7, 2))
        yield* s.endTurn("thread")
        const again = (yield* s.updateStarted("thread")).at(-1)!

        assert.deepStrictEqual(told(again), [
          ["PR 7", checksFailed(7), checksFailed(7, 2)],
          ["PR 8", mergedPullRequest(8)],
        ])
        assert.isUndefined(cutOffIn(again))
      }),
  )

  it.effect(
    `tells ${subscriber} an Update its busy agent refused again, once the agent ran another Turn`,
    () =>
      Effect.gen(function* () {
        const s = yield* launch
        yield* s.subscribedThread("thread", [
          [7, "ChecksFailed"],
          [99, "MergeConflict"],
        ])

        yield* s.record(checksFailed(7))
        yield* s.updateStarted("thread")
        yield* s.refuseAsBusy("thread")
        yield* s.send("thread", "How is it going?")
        yield* s.refuseAsBusy("thread")
        const whileBusy = yield* s.considered("thread")

        yield* s.agentStartsItsOwnTurn("thread")
        yield* s.endTurn("thread")
        const again = (yield* s.updateStarted("thread")).at(-1)!
        yield* s.endTurn("thread")
        const after = yield* s.considered("thread")

        assert.lengthOf(whileBusy, 3)
        assert.deepStrictEqual(told(again), [["PR 7", checksFailed(7)]])
        assert.strictEqual(after.at(-1)?.id, again.id)
      }),
  )

  it.effect(
    `tells ${subscriber} a refused Update again once the cut-off Turn its agent was still on ends`,
    () =>
      Effect.gen(function* () {
        const s = yield* launch
        yield* s.subscribedThread("thread", [
          [7, "PullRequestMerged"],
          [99, "MergeConflict"],
        ])

        yield* s.send("thread", "Ship the parser")
        const cutOff = (yield* s.turns("thread")).at(-1)!
        yield* s.record(mergedPullRequest(7))
        yield* s.lose("thread")
        yield* s.updateStarted("thread")
        yield* s.refuseAsBusy("thread")
        yield* TestClock.adjust("1 second")
        yield* s.hostEnds("thread", cutOff.id)
        const again = (yield* s.updateStarted("thread")).at(-1)!

        yield* s.refuseAsBusy("thread")
        const after = yield* s.considered("thread")

        assert.deepStrictEqual(told(again), [["PR 7", mergedPullRequest(7)]])
        assert.strictEqual(after.at(-1)?.id, again.id)
      }),
  )

  for (const [alsoRefused, message] of [
    ["an earlier Update", null],
    ["the user's message", "Are you there?"],
  ] as const) {
    it.effect(
      `tells ${subscriber} a refused Update again once the cut-off Turn ends, when the agent refused ${alsoRefused} in between`,
      () =>
        Effect.gen(function* () {
          const s = yield* launch
          yield* s.subscribedThread("thread", [
            [7, "PullRequestMerged"],
            [8, "PullRequestMerged"],
            [99, "MergeConflict"],
          ])

          yield* s.send("thread", "Ship the parser")
          const cutOff = (yield* s.turns("thread")).at(-1)!
          yield* s.record(mergedPullRequest(7))
          yield* s.lose("thread")
          yield* s.updateStarted("thread")
          yield* s.refuseAsBusy("thread")

          if (message !== null) {
            yield* s.send("thread", message)
            yield* s.refuseAsBusy("thread")
          }

          yield* s.record(mergedPullRequest(8))
          yield* s.updateStarted("thread")
          yield* s.refuseAsBusy("thread")
          yield* TestClock.adjust("1 second")
          yield* s.hostEnds("thread", cutOff.id)
          const again = (yield* s.updateStarted("thread")).at(-1)!

          yield* s.refuseAsBusy("thread")
          const after = yield* s.considered("thread")

          assert.deepStrictEqual(told(again), [
            ["PR 7", mergedPullRequest(7)],
            ["PR 8", mergedPullRequest(8)],
          ])
          assert.strictEqual(after.at(-1)?.id, again.id)
        }),
    )
  }

  it.effect(`tells ${subscriber} an Update Glass quit before handing over again`, () =>
    Effect.gen(function* () {
      const s = yield* launch
      yield* s.subscribedThread("thread", [[7, "PullRequestMerged"]])

      yield* s.record(mergedPullRequest(7))
      const [, lost] = yield* s.updateStarted("thread")
      yield* s.quitBeforeHandOver("thread")

      const again = yield* until(
        s.watched("thread"),
        (all) => all.length === 3,
        "the Update to be sent again",
      )

      assert.deepStrictEqual(told(again.at(-1)!), told(lost!))
    }),
  )
}

it.effect("gives a Lead back the message of a wake its agent's own Turn displaced", () =>
  Effect.gen(function* () {
    const s = yield* (yield* withALead).launch
    yield* s.subscribedThread("thread", [[99, "MergeConflict"]])
    yield* s.send("thread", "Ship the parser", attached)
    yield* s.lose("thread")
    yield* s.woken("thread")
    yield* s.agentStartsItsOwnTurn("thread")
    yield* s.endTurn("thread")
    const again = yield* s.woken("thread")

    assert.deepStrictEqual(cutOffIn(again), { inARow: 1, messages: [fromUser("Ship the parser")] })
    assert.deepStrictEqual({ images: again.images, feedback: again.feedback }, attached)
  }),
)

it.effect(
  "doesn't wake a Lead with nothing to say once the user wrote after a lost or refused wake",
  () =>
    Effect.gen(function* () {
      const s = yield* (yield* withALead).launch
      yield* s.subscribedThread("thread", [[99, "MergeConflict"]])
      yield* s.send("thread", "Ship the parser")
      yield* s.lose("thread")

      for (const _ of [1, 2, 3]) {
        yield* s.woken("thread")
        yield* s.lose("thread")
      }

      yield* s.send("thread", "Leave it")
      yield* s.endTurn("thread")
      const afterLosses = yield* s.considered("thread")

      yield* s.send("thread", "Ship the linter")
      yield* s.lose("thread")
      yield* s.woken("thread")
      yield* s.refuseAsBusy("thread")
      yield* s.send("thread", "Leave that too")
      yield* s.endTurn("thread")
      const afterRefusal = yield* s.considered("thread")

      assert.strictEqual(afterLosses.at(-1)?.message, "Leave it")
      assert.strictEqual(afterRefusal.at(-1)?.message, "Leave that too")
    }),
)

it.effect(
  "gives a Lead back a wake's message when the busy agent refused the user's next one too",
  () =>
    Effect.gen(function* () {
      const s = yield* (yield* withALead).launch
      yield* s.subscribedThread("thread", [[99, "MergeConflict"]])
      yield* s.send("thread", "Ship the parser")
      yield* s.lose("thread")
      yield* s.woken("thread")
      yield* s.refuseAsBusy("thread")
      yield* s.send("thread", "How is it going?")
      yield* s.refuseAsBusy("thread")
      yield* s.agentStartsItsOwnTurn("thread")
      yield* s.endTurn("thread")

      assert.deepStrictEqual(cutOffIn(yield* s.woken("thread"))?.messages, [
        fromUser("Ship the parser"),
      ])
    }),
)

it.effect("tells a Settled Thread only the PR's end again, and nothing once settled by hand", () =>
  Effect.gen(function* () {
    const database = yield* databaseWithAThread
    const s = yield* sendingOn(database)

    yield* s.subscribedThread("thread", [
      [7, "ChecksFailed"],
      [8, "PullRequestMerged"],
    ])
    yield* s.record(checksFailed(7), mergedPullRequest(8))
    yield* s.updateStarted("thread")
    yield* s.agentStartsItsOwnTurn("thread")
    yield* Effect.acquireRelease(
      Effect.sync(() => settled.add("thread")),
      () => Effect.sync(() => settled.delete("thread")),
    )
    yield* s.endTurn("thread")
    const again = (yield* s.updateStarted("thread")).at(-1)!

    yield* s.agentStartsItsOwnTurn("thread")
    yield* SqlClient.SqlClient.pipe(
      Effect.flatMap(
        (sql) =>
          sql`UPDATE thread SET settled_at = ${DateTime.formatIso(DateTime.makeUnsafe("2026-12-01"))}`,
      ),
      Effect.provide(database),
    )
    yield* s.endTurn("thread")
    yield* s.record(checksFailed(7, 2))
    yield* s.allEnded
    const after = yield* s.turns("thread")

    assert.deepStrictEqual(told(again), [["PR 8", mergedPullRequest(8)]])
    assert.lengthOf(after, 5)
  }),
)

it.effect("doesn't send the Global chat an Update again that it never got", () =>
  Effect.gen(function* () {
    const database = yield* databaseWithAThread
    const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database))

    const s = yield* sendingOn(database)
    yield* s.subscribedThread("thread", [[7, "PullRequestMerged"]])
    yield* s.record(mergedPullRequest(7))
    yield* s.updateStarted("thread")
    yield* s.refuseAsBusy("thread")
    const owed = yield* s.owedSubscribers

    yield* sql`INSERT INTO global_chat ${sql.insert({ id: "global-chat", model: null, effort: null })}`
    yield* sql`INSERT INTO global_chat_session ${sql.insert({ id: "session", started_at: "2026-11-20", ended_at: null })}`
    yield* sql`UPDATE thread_turn SET thread_id = 'session' WHERE thread_id = 'thread'`

    assert.deepStrictEqual(owed, ["thread"])
    assert.deepStrictEqual(yield* s.owedSubscribers, [])
  }),
)
