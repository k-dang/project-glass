import { assert, describe, it } from "@effect/vitest"
import {
  EverySchedule,
  LeadThreadClosed,
  LeadThreadOpen,
  OnceSchedule,
  PullRequestRef,
  ScheduleSubject,
  ThreadFinishedEvent,
  ThreadPullRequest,
  ThreadSubject,
  TurnDone,
  TurnEnded,
  Update,
} from "@glass/contracts"
import { Context, DateTime, Duration, Effect, Layer, Stream, SubscriptionRef } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { databaseWithAThread, subscriptionServices } from "../test/subscriptionStore"
import { until } from "../test/until"
import { EventLog } from "./EventLog"
import { endedOnce } from "./GlassSource"
import { LeadThreads } from "./LeadThreads"
import { type Stalled, stalledThreads } from "./stalledThreads"
import { Subscriptions } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { deliveredOf } from "./updateDelivery"
import { pendingOf } from "./Updates"
import { openWith } from "../test/openWith"

const LEAD = "thread"

const WORKER = "worker"

const at = DateTime.makeUnsafe("2026-11-28T17:00:00Z")

const openPullRequest = (threadId: string) =>
  new ThreadPullRequest({
    threadId,
    ref: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 }),
    url: "https://github.com/glass-demo/greeter/pull/7",
    title: "Greet in French",
    state: openWith("passing"),
  })

const threadStartedInALeadsTurn = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.toEpochMillis(at))
  const database = yield* databaseWithAThread
  const sql = Context.get(database, SqlClient.SqlClient)
  yield* sql`INSERT INTO lead ${sql.insert({ thread_id: LEAD, mark: "compass" })}`

  const pullRequests = yield* SubscriptionRef.make<ReadonlyArray<ThreadPullRequest>>([])

  const services = yield* Layer.build(
    Layer.mergeAll(
      subscriptionServices,
      LeadThreads.layer,
      Layer.mock(Threads)({ watch: () => Stream.succeed([]) }),
      Layer.mock(ThreadPullRequests)({ watch: () => SubscriptionRef.changes(pullRequests) }),
    ).pipe(Layer.provideMerge(Layer.succeedContext(database))),
  )

  const transcripts = Context.get(services, Transcripts)
  const subscriptions = Context.get(services, Subscriptions)
  const eventLog = Context.get(services, EventLog)

  const startTurn = (threadId: string) =>
    transcripts
      .startOrQueue(threadId, { message: "Go on", images: [], context: null })
      .pipe(Effect.andThen(transcripts.runningTurn(threadId)))

  const endTurn = Effect.fnUntraced(function* (threadId: string) {
    yield* TestClock.adjust("1 minute")
    const turnId = yield* transcripts.runningTurn(threadId)
    assert.isNotNull(turnId)
    const ended = { at: yield* DateTime.now, ending: TurnDone.make({}) }
    yield* transcripts.save(threadId, [TurnEnded.make({ turnId, ended })])

    return ended
  })

  const leadsTurn = yield* startTurn(LEAD)

  const leadThreads = Context.get(services, LeadThreads)

  yield* leadThreads.starting(LEAD, { id: WORKER, name: "Greet in French" }, (saveRow) =>
    sql`INSERT INTO thread ${sql.insert({
      id: WORKER,
      name: WORKER,
      owner: "glass-demo",
      repo: "greeter",
      base_branch: "main",
      harness: "pi",
      folder: WORKER,
      started_by: LEAD,
      created_at: DateTime.formatIso(at),
    })}`.pipe(Effect.andThen(saveRow), Effect.orDie),
  )

  const saveLater = (waitsFor: string | null) =>
    leadThreads.save(LEAD, { id: null, name: "Pick a tone", task: "Or two.", waitsFor })

  const stalled = yield* stalledThreads.pipe(Effect.provide(services))
  const latest = yield* SubscriptionRef.make<Stalled>(new Map())
  yield* stalled.pipe(
    Stream.runForEach((now) => SubscriptionRef.set(latest, now)),
    Effect.forkScoped,
  )

  const isStalled = (now: Stalled) => now.has(WORKER)

  const startWorker = subscriptions
    .follow(LEAD, {
      subject: ThreadSubject.make({ threadId: WORKER }),
      kinds: ["ThreadFinished"],
      note: "",
      since: at,
    })
    .pipe(Effect.andThen(startTurn(WORKER)))

  const recordFinish = (ended: Effect.Success<ReturnType<typeof endTurn>>) =>
    eventLog.record("glass", [
      {
        subject: WORKER,
        once: endedOnce(WORKER, ended, at)!,
        event: ThreadFinishedEvent.make({ threadId: WORKER, name: WORKER, endedAt: ended.at }),
      },
    ])

  const startLeadsUpdate = Effect.gen(function* () {
    const states = yield* subscriptions.states(LEAD)
    const lastMessageTurn = yield* transcripts.lastMessageTurn(LEAD)
    const pending = yield* pendingOf(eventLog, states, lastMessageTurn, false)

    yield* transcripts.startIfIdle(
      LEAD,
      {
        message: "",
        images: [],
        feedback: [],
        context: Update.make({ subscriptions: [] }),
      },
      () => subscriptions.deliver(deliveredOf(pending)),
    )
  })

  return {
    startTurn,
    endTurn,
    loseLeadsTurn: transcripts
      .advance(LEAD, leadsTurn!, { type: "handOver" })
      .pipe(Effect.andThen(transcripts.advanceThreads([LEAD], { type: "notOnHost" }))),
    leadThreads,
    saveLater,
    openPullRequestOf: (threadId: string) =>
      SubscriptionRef.set(pullRequests, [openPullRequest(threadId)]),
    stalledIdsWhere: (arrived: (ids: ReadonlyArray<string>) => boolean) =>
      until(SubscriptionRef.changes(latest).pipe(Stream.map((now) => [...now.keys()])), arrived),
    stalledNow: until(stalled).pipe(Effect.map(isStalled)),
    becomesStalled: until(
      SubscriptionRef.changes(latest),
      isStalled,
      "the Thread to be Stalled",
    ).pipe(Effect.map((now) => now.get(WORKER))),
    stopsBeingStalled: until(
      SubscriptionRef.changes(latest),
      (now) => !isStalled(now),
      "the Thread not to be Stalled",
    ),
    startWorker,
    recordFinish,
    startLeadsUpdate,
    schedule: (id: string, when: ScheduleSubject["when"]) =>
      subscriptions.subscribe(
        { threadId: LEAD, turnId: leadsTurn },
        {
          subject: Effect.succeed(ScheduleSubject.make({ id, when })),
          kinds: ["ScheduleDue"],
          note: "Look again",
        },
      ),
    endSchedule: (id: string) => subscriptions.end(LEAD, id),
  }
})

describe("an Open Thread of a Lead", () => {
  it.effect("is Stalled from when its Lead's Turn ends until its next one starts", () =>
    Effect.gen(function* () {
      const f = yield* threadStartedInALeadsTurn
      assert.isFalse(yield* f.stalledNow)

      const ended = yield* f.endTurn(LEAD)
      assert.deepStrictEqual(yield* f.becomesStalled, ended.at)

      yield* f.startTurn(LEAD)
      yield* f.stopsBeingStalled
    }),
  )

  it.effect("isn't Stalled while Glass is about to wake its Lead after a cut-off Turn", () =>
    Effect.gen(function* () {
      const f = yield* threadStartedInALeadsTurn
      yield* f.loseLeadsTurn

      assert.isFalse(yield* f.stalledNow)
    }),
  )

  it.effect("isn't Stalled from when it starts until its Lead's Update has run", () =>
    Effect.gen(function* () {
      const f = yield* threadStartedInALeadsTurn
      yield* f.startWorker
      yield* f.endTurn(LEAD)
      assert.isFalse(yield* f.stalledNow, "while it works")

      const finished = yield* f.endTurn(WORKER)
      assert.isFalse(yield* f.stalledNow, "before Glass records the finish")

      yield* f.recordFinish(finished)
      assert.isFalse(yield* f.stalledNow, "before Glass tells the Lead")

      yield* f.startLeadsUpdate
      assert.isFalse(yield* f.stalledNow, "while the Update runs")

      const ended = yield* f.endTurn(LEAD)
      assert.deepStrictEqual(yield* f.becomesStalled, ended.at)
    }),
  )

  it.effect("isn't Stalled while it has an open PR", () =>
    Effect.gen(function* () {
      const f = yield* threadStartedInALeadsTurn
      yield* f.openPullRequestOf(WORKER)
      yield* f.endTurn(LEAD)
      assert.isFalse(yield* f.stalledNow)

      yield* f.openPullRequestOf("another-worker")
      yield* f.becomesStalled
    }),
  )

  it.effect("that hasn't started is Stalled only once the Thread it waited for is Closed", () =>
    Effect.gen(function* () {
      const f = yield* threadStartedInALeadsTurn
      yield* f.saveLater(null)
      const waiting = yield* f.saveLater(WORKER)
      yield* f.endTurn(LEAD)
      assert.deepStrictEqual(yield* f.stalledIdsWhere((ids) => ids.length > 0), [WORKER])

      yield* f.leadThreads.stand(LEAD, WORKER, LeadThreadClosed.make({}))
      assert.deepStrictEqual(
        yield* f.stalledIdsWhere((ids) => !ids.includes(WORKER) && ids.length > 0),
        [waiting.id],
      )

      yield* f.leadThreads.stand(LEAD, WORKER, LeadThreadOpen.make({}))
      yield* f.becomesStalled
      yield* f.stalledIdsWhere((ids) => !ids.includes(waiting.id))
    }),
  )

  it.effect(
    "isn't Stalled while its Lead has a one-time Schedule to come, which a repeating one doesn't do",
    () =>
      Effect.gen(function* () {
        const f = yield* threadStartedInALeadsTurn
        yield* f.schedule("hourly", EverySchedule.make({ interval: Duration.hours(1) }))

        const once = yield* f.schedule(
          "once",
          OnceSchedule.make({ at: DateTime.addDuration(at, "20 minutes") }),
        )

        yield* f.endTurn(LEAD)
        assert.isFalse(yield* f.stalledNow)

        yield* f.endSchedule(once.id)
        yield* f.becomesStalled
      }),
  )
})
