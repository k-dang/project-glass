import { assert, describe, it } from "@effect/vitest"
import {
  EverySchedule,
  FollowedRepository,
  OnceSchedule,
  PullRequestRef,
  ScheduleSubject,
  ThreadFinishedEvent,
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
import { Issues } from "./Issues"
import { type Mirror, PullRequestMirror } from "./PullRequestMirror"
import { issueKey, type Stalled, stalledIssues } from "./stalledIssues"
import { Subscriptions } from "./Subscriptions"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { deliveredOf, GIVES_UP_AFTER } from "./updateDelivery"
import { pendingOf } from "./Updates"

const LEAD = "thread"

const WORKER = "worker"

const BRANCH = "feature/french"

const at = DateTime.makeUnsafe("2026-11-28T17:00:00Z")

const mirrorWithOpenPullRequest = (headBranch: string): Mirror => ({
  viewer: "kevin",
  teams: [],
  repositories: [
    {
      repository: new FollowedRepository({ owner: "glass-demo", repo: "greeter" }),
      fullyReadAt: at,
      syncedAt: at,
      pullRequests: [
        {
          id: "PR_7",
          ref: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 }),
          url: "https://github.com/glass-demo/greeter/pull/7",
          title: "Greet in French",
          author: "kevin",
          isDraft: false,
          createdAt: at,
          updatedAt: at,
          base: "b0",
          head: "h7",
          headBranch,
          checks: "passing",
          attention: null,
          details: null,
          viewerIsAuthor: true,
          viewerHasDrafts: false,
          viewerHasSubmittedReview: false,
          requestedUsers: [],
          requestedTeams: [],
        },
      ],
    },
  ],
})

const issueFiledInALeadsTurn = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.toEpochMillis(at))
  const database = yield* databaseWithAThread
  const sql = Context.get(database, SqlClient.SqlClient)
  yield* sql`INSERT INTO lead ${sql.insert({ thread_id: LEAD, mark: "compass" })}`

  const mirror = yield* SubscriptionRef.make<Mirror | undefined>(undefined)

  const services = yield* Layer.build(
    Layer.mergeAll(
      subscriptionServices,
      Issues.layer,
      Layer.mock(Threads)({ watch: () => Stream.succeed([]) }),
      Layer.mock(PullRequestMirror)({
        saved: SubscriptionRef.get(mirror),
        changes: SubscriptionRef.changes(mirror),
      }),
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

  const issue = yield* Context.get(services, Issues).file(LEAD, {
    title: "Greet in French",
    description: "Say bonjour.",
  })

  const stalled = yield* stalledIssues.pipe(Effect.provide(services))
  const latest = yield* SubscriptionRef.make<Stalled>(new Map())
  yield* stalled.pipe(
    Stream.runForEach((now) => SubscriptionRef.set(latest, now)),
    Effect.forkScoped,
  )

  const isStalled = (now: Stalled) => now.has(issueKey(issue))

  const startWorker = sql`INSERT INTO thread ${sql.insert({
    id: WORKER,
    name: WORKER,
    owner: "glass-demo",
    repo: "greeter",
    base_branch: "main",
    branch: BRANCH,
    harness: "pi",
    folder: WORKER,
    started_by: LEAD,
    issue: issue.number,
    created_at: DateTime.formatIso(at),
  })}`.pipe(
    Effect.andThen(
      subscriptions.follow(
        LEAD,
        ThreadSubject.make({ threadId: WORKER }),
        ["ThreadFinished"],
        "",
        at,
      ),
    ),
    Effect.andThen(startTurn(WORKER)),
  )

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
        redelivers: false,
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
    openPullRequestOn: (headBranch: string) =>
      SubscriptionRef.set(mirror, mirrorWithOpenPullRequest(headBranch)),
    stalledNow: until(stalled).pipe(Effect.map(isStalled)),
    becomesStalled: until(
      SubscriptionRef.changes(latest),
      isStalled,
      "the Issue to be Stalled",
    ).pipe(Effect.map((now) => now.get(issueKey(issue)))),
    stopsBeingStalled: until(
      SubscriptionRef.changes(latest),
      (now) => !isStalled(now),
      "the Issue not to be Stalled",
    ),
    startWorker,
    recordFinish,
    startLeadsUpdate,
    schedule: (id: string, when: ScheduleSubject["when"]) =>
      subscriptions.subscribe(
        LEAD,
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

describe("an Issue in progress", () => {
  it.effect("is Stalled from when its Lead's Turn ends until its next one starts", () =>
    Effect.gen(function* () {
      const f = yield* issueFiledInALeadsTurn
      assert.isFalse(yield* f.stalledNow)

      const ended = yield* f.endTurn(LEAD)
      assert.deepStrictEqual(yield* f.becomesStalled, ended.at)

      yield* f.startTurn(LEAD)
      yield* f.stopsBeingStalled
    }),
  )

  it.effect("isn't Stalled while Glass is about to wake its Lead after a cut-off Turn", () =>
    Effect.gen(function* () {
      const f = yield* issueFiledInALeadsTurn
      yield* f.loseLeadsTurn

      assert.isFalse(yield* f.stalledNow)
    }),
  )

  it.effect("isn't Stalled from when its Thread starts until its Lead's Update has run", () =>
    Effect.gen(function* () {
      const f = yield* issueFiledInALeadsTurn
      yield* f.startWorker
      yield* f.endTurn(LEAD)
      assert.isFalse(yield* f.stalledNow, "while its Thread works")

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

  it.effect("is Stalled once Glass gives up on the Updates for its Thread", () =>
    Effect.gen(function* () {
      const f = yield* issueFiledInALeadsTurn
      yield* f.startWorker
      yield* f.endTurn(LEAD)

      for (let update = 0; update < GIVES_UP_AFTER; update++) {
        yield* f.recordFinish(yield* f.endTurn(WORKER))
        assert.isFalse(yield* f.stalledNow)
        yield* f.startLeadsUpdate
        yield* f.endTurn(LEAD)
        yield* f.startTurn(WORKER)
      }

      yield* f.recordFinish(yield* f.endTurn(WORKER))
      assert.isTrue(yield* f.stalledNow)
    }),
  )

  it.effect("isn't Stalled while its Thread's branch has an open PR", () =>
    Effect.gen(function* () {
      const f = yield* issueFiledInALeadsTurn
      yield* f.startWorker
      yield* f.openPullRequestOn(BRANCH)
      yield* f.endTurn(LEAD)
      yield* f.recordFinish(yield* f.endTurn(WORKER))
      yield* f.startLeadsUpdate
      yield* f.endTurn(LEAD)
      assert.isFalse(yield* f.stalledNow)

      yield* f.openPullRequestOn("feature/german")
      yield* f.becomesStalled
    }),
  )

  it.effect(
    "isn't Stalled while its Lead has a one-time Schedule to come, which a repeating one doesn't do",
    () =>
      Effect.gen(function* () {
        const f = yield* issueFiledInALeadsTurn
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
