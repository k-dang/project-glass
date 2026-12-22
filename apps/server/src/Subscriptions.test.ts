import { assert, it } from "@effect/vitest"
import {
  IssueDone,
  localPlace,
  PullRequestClosedEvent,
  PullRequestRef,
  PullRequestSubject,
  type Subscription,
} from "@glass/contracts"
import { Context, DateTime, Deferred, Effect, Layer, Predicate, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { VIEWER } from "../test/fakePullRequest"
import {
  fail,
  failed,
  kindsTold,
  minutesFromNow,
  subscribe,
  subscribeArguments,
} from "../test/pullRequestUpdates"
import {
  calledBy,
  callsFrom,
  createdBy,
  filing,
  forIssue,
  glassCall,
  repository,
  sayingWhereIssueStands,
  settled,
  threadsFixture,
} from "../test/threadsFixture"
import {
  databaseWithAThread,
  startUsersTurn,
  subscriptionServices,
} from "../test/subscriptionStore"
import {
  greeterPullRequest,
  pullRequestFor,
  threadWithPullRequest,
} from "../test/threadWithPullRequest"
import { EventLog } from "./EventLog"
import { SubscribeToOpenedPullRequests } from "./SubscribeToOpenedPullRequests"
import { Subscriptions } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Continues } from "./updateDelivery"
import { watchSettledIds } from "../test/standings"
import { moveBranch } from "../test/syntheticCheckout"
import { until } from "../test/until"

type Fixture = Effect.Success<typeof threadsFixture>

const subscriptionsOf = (
  f: Fixture,
  threadId: string,
  arrived: (subscriptions: ReadonlyArray<Subscription>) => boolean,
) => until(f.client.WatchSubscriptions({ subscriber: threadId }), arrived)

const greeter = (number: number) => ({ owner: "glass-demo", repo: "greeter", number })

const followingGreeter = Effect.gen(function* () {
  const f = yield* threadsFixture
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  f.github.seedPullRequest(greeterPullRequest(7, "feature/greet"))

  return f
})

it.live(
  "subscribes a Thread once to the PR it opens, so the user's comment there reaches it, but not to one opened before the Thread began",
  () =>
    Effect.gen(function* () {
      const f = yield* threadWithPullRequest
      const [own] = yield* subscriptionsOf(f, f.thread.id, (all) => all.length === 1)

      f.pullRequest.addComment({
        author: VIEWER.login,
        bodyHtml: "Add a test",
        createdAt: yield* minutesFromNow(1),
      })
      yield* f.client.ListPullRequests()
      const [, update] = yield* f.transcript(f.thread.id, settled(2))

      yield* f.client.EndSubscription({ subscriber: f.thread.id, subscriptionId: own?.id ?? "" })
      const earlier = yield* pullRequestFor(f, 8, undefined, { createdAt: "2026-01-01T00:00:00Z" })

      for (const number of [9, 10]) {
        const { thread } = yield* pullRequestFor(f, number)
        yield* subscriptionsOf(f, thread.id, (all) => all.length === 1)
      }

      assert.deepStrictEqual(kindsTold(update), [["greeter#7", "UserComment"]])
      assert.deepStrictEqual(yield* subscriptionsOf(f, f.thread.id, () => true), [])
      assert.deepStrictEqual(yield* subscriptionsOf(f, earlier.thread.id, () => true), [])
    }),
)

it.live("subscribes a Thread to a PR it finds after a newer one", () =>
  Effect.gen(function* () {
    const f = yield* threadWithPullRequest
    yield* subscriptionsOf(f, f.thread.id, (all) => all.length === 1)

    f.github.seedPullRequest({
      ...greeterPullRequest(6, "feature/earlier"),
      createdAt: DateTime.formatIso(f.thread.createdAt),
    })
    moveBranch(f.worktree(f.thread.id), { visited: ["feature/earlier"] })
    yield* f.send(f.thread.id, "Go on")

    yield* subscriptionsOf(f, f.thread.id, (all) => all.length === 2)
  }),
)

it.live("subscribes a Thread to a PR Glass quit before saving", () =>
  Effect.gen(function* () {
    const f = yield* threadWithPullRequest
    yield* subscriptionsOf(f, f.thread.id, (all) => all.length === 1)
    yield* f.quit

    const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))
    database.exec("DELETE FROM thread_pull_request; DELETE FROM subscription")
    database.close()

    const client = yield* f.restart
    yield* subscriptionsOf({ ...f, client }, f.thread.id, (all) => all.length === 1)
  }),
)

it.live("ends a Thread's Subscriptions when the user settles it", () =>
  Effect.gen(function* () {
    const f = yield* followingGreeter
    const thread = yield* f.start(subscribe("Keep it green", greeter(7)))
    yield* f.transcript(thread.id, settled(1))
    yield* subscriptionsOf(f, thread.id, (all) => all.length === 1)

    yield* f.client.SettleThread({ threadId: thread.id })

    assert.deepStrictEqual(yield* subscriptionsOf(f, thread.id, (all) => all.length === 0), [])
  }),
)

it.live(
  "tells a Thread that settled on its own nothing but final news, ending its Subscriptions",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      const pullRequest = f.github.seedPullRequest(greeterPullRequest(7, "feature/greet"))
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Keep the greeting green"))
      const asked = forIssue(subscribe("Keep it green", greeter(7)), 1)
      const thread = createdBy(yield* fromLead(glassCall("create_thread", asked)))
      yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsOf(f, thread.id, (all) => all.length === 1)

      yield* fromLead(sayingWhereIssueStands(1, IssueDone.make({})))
      yield* until(
        watchSettledIds(f.client),
        (ids) => ids.includes(thread.id),
        `Thread ${thread.id} settled`,
      )
      fail(pullRequest, failed("lint"))
      yield* f.client.ListPullRequests()

      yield* subscriptionsOf(f, thread.id, (all) => all.length === 0)
      assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)
    }),
)

const refusal = {
  status: "failed" as const,
  text: "Only a Turn a message started can subscribe. Glass started this one, or it began by itself.",
}

const newThread = (message: string) => ({
  repository: { owner: repository.owner, repo: repository.repo },
  baseBranch: "main",
  place: localPlace,
  harness: "pi",
  model: null,
  effort: null,
  message,
})

const subscribeArgs = JSON.stringify(subscribeArguments("Keep it green", greeter(7)))

it.live("refuses a Subscription asked for in a Turn Glass started", () =>
  Effect.gen(function* () {
    const f = yield* followingGreeter

    const thread = yield* f.start(
      `${glassCall("create_thread", newThread("Say hello"))}\non-update:subscribe ${subscribeArgs}`,
    )

    const [, update] = yield* f.transcript(thread.id, settled(2))

    assert.equal(update?.context?._tag, "Update")
    assert.deepStrictEqual(calledBy(update), refusal)
    assert.isEmpty(
      (yield* subscriptionsOf(f, thread.id, () => true)).filter(({ subject }) =>
        Predicate.isTagged(subject, "PullRequest"),
      ),
    )
  }),
)

it.live("refuses a Subscription asked for in a Turn the Agent harness started by itself", () =>
  Effect.gen(function* () {
    const f = yield* followingGreeter

    const thread = yield* f.start(
      `Start a command in the background\nthen-unprompted:subscribe ${subscribeArgs}`,
    )

    const [, unprompted] = yield* f.transcript(thread.id, settled(2))

    assert.deepStrictEqual(calledBy(unprompted), refusal)
    assert.deepStrictEqual(yield* subscriptionsOf(f, thread.id, () => true), [])
  }),
)

const storeInAUsersTurn = Effect.gen(function* () {
  const context = yield* Layer.build(
    subscriptionServices.pipe(Layer.provide(Layer.succeedContext(yield* databaseWithAThread))),
  )

  return {
    subscriptions: Context.get(context, Subscriptions),
    eventLog: Context.get(context, EventLog),
    usersTurn: yield* startUsersTurn.pipe(Effect.provide(context)),
  }
})

const askedIn = (turnId: string | null) => ({ threadId: "thread", turnId })

const greeterSeven = {
  subject: Effect.succeed(PullRequestSubject.make({ pullRequest: new PullRequestRef(greeter(7)) })),
  kinds: ["ChecksFailed" as const],
  note: "Keep it green",
}

it.effect("subscribes no Thread that was removed while Glass subscribed another", () =>
  Effect.gen(function* () {
    const database = yield* databaseWithAThread
    const sql = Context.get(database, SqlClient.SqlClient)
    const followed: string[] = []
    const last = yield* Deferred.make<void>()

    for (const [index, threadId] of ["first", "removed", "last"].entries())
      yield* sql`
        INSERT INTO thread_pull_request ${sql.insert({
          thread_id: threadId,
          ...greeter(7),
          branch: "feature/greet",
          url: "https://github.com/glass-demo/greeter/pull/7",
          title: "Greet by name",
          opened_at: `2026-12-01T10:0${index}:00.000Z`,
          subscribed: 0,
        })}
      `

    yield* Layer.build(
      SubscribeToOpenedPullRequests.pipe(
        Layer.provide([
          Layer.succeedContext(database),
          Layer.mock(ThreadPullRequests)({ saves: () => Stream.make(undefined) }),
          Layer.mock(Subscriptions)({
            follow: (threadId) =>
              Effect.gen(function* () {
                followed.push(threadId)
                yield* sql`DELETE FROM thread_pull_request WHERE thread_id = 'removed'`

                if (threadId === "last") yield* Deferred.succeed(last, undefined)
              }).pipe(Effect.orDie),
          }),
        ]),
      ),
    )

    yield* Deferred.await(last)
    assert.deepStrictEqual(followed, ["first", "last"])
  }),
)

it.effect("refuses a Subscription asked for by a Turn Glass has no record of", () =>
  Effect.gen(function* () {
    const { subscriptions, usersTurn } = yield* storeInAUsersTurn

    const unheardOf = yield* subscriptions
      .subscribe("thread", askedIn("a-turn-the-journal-has-not-brought"), greeterSeven)
      .pipe(Effect.flip)

    const betweenTurns = yield* subscriptions
      .subscribe("thread", askedIn(null), greeterSeven)
      .pipe(Effect.flip)

    const asked = yield* subscriptions.subscribe("thread", askedIn(usersTurn), greeterSeven)

    assert.strictEqual(unheardOf.message, refusal.text)
    assert.strictEqual(betweenTurns.message, refusal.text)
    assert.strictEqual(asked.note, "Keep it green")
  }),
)

it.effect("refuses to record an Update for a Subscription the user has ended", () =>
  Effect.gen(function* () {
    const { subscriptions, usersTurn } = yield* storeInAUsersTurn
    const { id } = yield* subscriptions.subscribe("thread", askedIn(usersTurn), greeterSeven)

    const delivered = [
      {
        subscriptionId: id,
        next: Continues({
          progress: {
            deliveredThrough: 1,
            updatesInARow: 1,
            afterMessage: null,
            dueAfter: null,
          },
        }),
      },
    ]

    yield* subscriptions.deliver(delivered)
    yield* subscriptions.end("thread", id)
    const refused = yield* subscriptions.deliver(delivered).pipe(Effect.flip)

    assert.strictEqual(refused.message, "A Subscription ended before it was told.")
  }),
)

it.effect("tells a Subscription made again only the Events from then on", () =>
  Effect.gen(function* () {
    const { subscriptions, eventLog, usersTurn } = yield* storeInAUsersTurn
    yield* subscriptions.subscribe("thread", askedIn(usersTurn), greeterSeven)

    yield* eventLog.record("github", [
      {
        subject: "glass-demo/greeter#7",
        event: PullRequestClosedEvent.make({
          pullRequest: new PullRequestRef(greeter(7)),
          closedAt: DateTime.makeUnsafe("2026-11-20T00:00:00Z"),
        }),
      },
    ])
    yield* subscriptions.subscribe("thread", askedIn(usersTurn), { ...greeterSeven, note: "Again" })

    const [again] = yield* subscriptions.states("thread")

    assert.strictEqual(again?.note, "Again")
    assert.strictEqual(again?.deliveredThrough, yield* eventLog.latestId)
  }),
)
