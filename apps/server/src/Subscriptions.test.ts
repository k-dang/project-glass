import { assert, it } from "@effect/vitest"
import {
  defaultSubscriptionKinds,
  listValues,
  localPlace,
  PullRequestClosedEvent,
  PullRequestRef,
  PullRequestSubject,
  type Subscription,
  ThreadFinishedEvent,
  ThreadSubject,
  TurnDone,
  TurnEnded,
  TurnStarted,
  Update,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Predicate } from "effect"
import {
  fail,
  failed,
  failedRuns,
  kindsTold,
  pass,
  subscribe,
  subscribeArguments,
  told,
} from "../test/pullRequestUpdates"
import {
  calledBy,
  callsFrom,
  createdBy,
  glassCall,
  holding,
  repository,
  settled,
  thisDevice,
  threadsFixture,
} from "../test/threadsFixture"
import {
  databaseWithAThread,
  startUsersTurn,
  subscriptionServices,
} from "../test/subscriptionStore"
import { TestClock } from "effect/testing"
import {
  greeterPullRequest,
  openPullRequest,
  threadWithPullRequest,
} from "../test/threadWithPullRequest"
import { EventLog } from "./EventLog"
import { Subscriptions } from "./Subscriptions"
import { Transcripts } from "./Transcripts"
import { Continues } from "./updateDelivery"
import { watchSettledIds } from "../test/standings"
import { until } from "../test/until"

type Fixture = Effect.Success<typeof threadsFixture>

const subscriptionsOf = (
  f: Fixture,
  threadId: string,
  arrived: (subscriptions: ReadonlyArray<Subscription>) => boolean,
) => until(f.client.WatchSubscriptions({ subscriber: threadId }), arrived)

const greeter = (number: number) =>
  new PullRequestRef({ owner: "glass-demo", repo: "greeter", number })

const followingGreeter = Effect.gen(function* () {
  const f = yield* threadsFixture
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  f.github.seedPullRequest(greeterPullRequest(7, "feature/greet"))

  return f
})

const watchedPullRequest = Effect.gen(function* () {
  const f = yield* threadWithPullRequest
  const watcher = yield* f.start(subscribe("Watch it", f.pullRequest, ["PullRequestMerged"]))
  yield* f.transcript(watcher.id, settled(1))
  yield* f.client.ListPullRequests()

  return f
})

it.live("tells a Thread what stands on its PR once the user subscribes it", () =>
  Effect.gen(function* () {
    const f = yield* threadWithPullRequest
    fail(f.pullRequest, failed("lint"))

    yield* f.client.SubscribeToPullRequest({ threadId: f.thread.id, pullRequest: greeter(7) })
    const [, update] = yield* f.transcript(f.thread.id, settled(2))

    assert.deepStrictEqual(failedRuns(update), ["https://ci.test/lint/1"])
  }),
)

it.live(
  "tells a Thread the user subscribes to a PR Glass already reads what stands on it, and nothing older",
  () =>
    Effect.gen(function* () {
      const f = yield* watchedPullRequest
      fail(f.pullRequest, failed("lint", 1))
      yield* f.client.ListPullRequests()
      pass(f.pullRequest)
      yield* f.client.ListPullRequests()
      fail(f.pullRequest, failed("lint", 2))
      yield* f.client.ListPullRequests()

      yield* f.client.SubscribeToPullRequest({ threadId: f.thread.id, pullRequest: greeter(7) })
      const [, update] = yield* f.transcript(f.thread.id, settled(2))

      assert.deepStrictEqual(failedRuns(update), ["https://ci.test/lint/2"])
    }),
)

it.live("delivers open reviews and skips a resolved conflict after checks pass", () =>
  Effect.gen(function* () {
    const f = yield* watchedPullRequest
    pass(f.pullRequest)
    yield* f.client.ListPullRequests()
    f.pullRequest.mergeable = "CONFLICTING"
    yield* f.client.ListPullRequests()
    f.pullRequest.mergeable = "MERGEABLE"

    for (const path of ["src/greet.ts", "README.md"]) {
      f.pullRequest.addReviewThread({
        path,
        line: 3,
        comments: [{ author: "alice", authorAssociation: "MEMBER", bodyHtml: "<p>Reword.</p>" }],
      })
      yield* f.client.ListPullRequests()
    }

    yield* f.client.SubscribeToPullRequest({ threadId: f.thread.id, pullRequest: greeter(7) })
    const [, update] = yield* f.transcript(f.thread.id, settled(2))

    const paths = told(update)?.flatMap(({ events }) =>
      events.flatMap((event) => {
        if (!Predicate.isTagged(event, "ReviewFeedback")) return assert.fail(event._tag)

        return event.reviewThreads.map(({ path }) => path)
      }),
    )

    assert.deepStrictEqual(paths, ["src/greet.ts", "README.md"])
  }),
)

it.live("tells a Thread every check failing on its PR", () =>
  Effect.gen(function* () {
    const f = yield* watchedPullRequest
    fail(f.pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()
    fail(f.pullRequest, failed("lint"), failed("test"))
    yield* f.client.ListPullRequests()

    yield* f.client.SubscribeToPullRequest({ threadId: f.thread.id, pullRequest: greeter(7) })
    const [, update] = yield* f.transcript(f.thread.id, settled(2))

    assert.deepStrictEqual(failedRuns(update), ["https://ci.test/lint/1", "https://ci.test/test/1"])
  }),
)

it.live(
  "lets the user subscribe a Thread only to its own open PR, and not once it is Settled",
  () =>
    Effect.gen(function* () {
      const f = yield* threadWithPullRequest

      const refused = (number: number) =>
        f.client
          .SubscribeToPullRequest({ threadId: f.thread.id, pullRequest: greeter(number) })
          .pipe(
            Effect.flip,
            Effect.map(({ message }) => message),
          )

      const another = yield* refused(8)
      yield* f.client.SettleThread({ threadId: f.thread.id })
      const whenSettled = yield* refused(7)

      assert.strictEqual(another, "glass-demo/greeter#8 isn't an open PR of this Thread.")
      assert.strictEqual(whenSettled, "This Thread is Settled. Bring it back or write to it first.")
      assert.isEmpty(yield* subscriptionsOf(f, f.thread.id, () => true))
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
      const asked = thisDevice(subscribe("Keep it green", greeter(7)))
      const thread = createdBy(yield* fromLead(glassCall("create_thread", asked)))
      yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsOf(f, thread.id, (all) => all.length === 1)

      const opened = f.github.seedPullRequest(greeterPullRequest(8, thread.branch!))
      yield* f.client.ListPullRequests()
      opened.edit({ state: "MERGED" })
      yield* f.client.ListPullRequests()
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

const leadThreadHolding = Effect.gen(function* () {
  const f = yield* threadsFixture
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  const lead = yield* f.startLead("The greeting.")

  const thread = createdBy(
    yield* callsFrom(f, lead.id)(glassCall("create_thread", thisDevice("hold:open-7"))),
  )

  yield* f.transcript(thread.id, holding)

  return { ...f, lead, thread }
})

it.live("subscribes a Thread a Lead started to the PR it opens, and not the Lead", () =>
  Effect.gen(function* () {
    const f = yield* leadThreadHolding
    const pullRequest = f.github.seedPullRequest(greeterPullRequest(7, f.thread.branch!))
    fail(pullRequest, failed("lint"))
    pullRequest.addReviewThread({
      path: "src/greet.ts",
      line: 3,
      comments: [{ author: "alice", authorAssociation: "MEMBER", bodyHtml: "<p>Reword.</p>" }],
    })
    yield* f.release("open-7")

    const [, update] = yield* f.transcript(f.thread.id, settled(2))
    const subscriptions = yield* subscriptionsOf(f, f.thread.id, (all) => all.length > 0)
    const ofLead = yield* subscriptionsOf(f, f.lead.id, () => true)

    assert.deepStrictEqual(
      subscriptions.map(({ kinds, note }) => [kinds, note]),
      [
        [
          defaultSubscriptionKinds,
          "Glass turned this Subscription on because a Lead started this Thread and the Thread opened this PR: look after your own PR, and never merge it.",
        ],
      ],
    )
    assert.deepStrictEqual(kindsTold(update), [["greeter#7", "ChecksFailed,ReviewFeedback"]])
    assert.deepStrictEqual(
      ofLead.map(({ subject }) => subject._tag),
      ["Thread"],
    )
  }),
)

it.live("leaves the PRs of Threads the user or another Thread started without a Subscription", () =>
  Effect.gen(function* () {
    const f = yield* threadWithPullRequest
    const create = glassCall("create_thread", thisDevice("hold:open-8"))
    const started = createdBy(yield* callsFrom(f, f.thread.id)(create))
    yield* openPullRequest(f, started, 8)

    for (const { id } of [f.thread, started])
      assert.isEmpty(
        (yield* subscriptionsOf(f, id, () => true)).filter(({ subject }) =>
          Predicate.isTagged(subject, "PullRequest"),
        ),
      )
  }),
)

it.live("keeps a Lead's Thread off its PR once the user turned the bell off", () =>
  Effect.gen(function* () {
    const f = yield* leadThreadHolding
    const { pullRequest } = yield* openPullRequest(f, f.thread, 7)
    const [subscription] = yield* subscriptionsOf(f, f.thread.id, (all) => all.length === 1)

    yield* f.client.EndSubscription({
      subscriber: f.thread.id,
      subscriptionId: subscription!.id,
    })

    pullRequest.push({ head: { sha: "h7-pushed", files: {} } })
    yield* f.client.ListPullRequests()
    yield* f.send(f.thread.id, "Push again")
    yield* f.transcript(f.thread.id, settled(2))

    const client = yield* f.restart
    fail(pullRequest, failed("lint"))
    yield* client.ListPullRequests()
    yield* until(client.WatchThreadPullRequests().pipe(listValues), (all) =>
      all.some(
        ({ state }) =>
          Predicate.isTagged(state, "Open") &&
          state.head === "h7-pushed" &&
          state.checks === "failing",
      ),
    )

    assert.isEmpty(yield* until(client.WatchSubscriptions({ subscriber: f.thread.id }), () => true))
    assert.lengthOf(yield* f.transcript(f.thread.id, settled(2), client), 2)
  }),
)

const refusal = {
  status: "failed" as const,
  text: "Only a running Turn that a message started, or that began by itself after one, can subscribe. This one ended, or it follows an Update.",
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
      `${glassCall("create_thread", { ...newThread("Say hello"), tellMeWhenDone: true })}\non-update:subscribe ${subscribeArgs}`,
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

it.live("subscribes in a Turn that began by itself after one a message started", () =>
  Effect.gen(function* () {
    const f = yield* followingGreeter

    const thread = yield* f.start(
      `Start a command in the background\nthen-unprompted:subscribe ${subscribeArgs}`,
    )

    const [, unprompted] = yield* f.transcript(thread.id, settled(2))

    assert.strictEqual(calledBy(unprompted).status, "done")
    const [subscription] = yield* subscriptionsOf(f, thread.id, (all) => all.length === 1)
    assert.strictEqual(subscription?.note, "Keep it green")
  }),
)

const storeInAUsersTurn = Effect.gen(function* () {
  const context = yield* Layer.build(
    subscriptionServices.pipe(Layer.provide(Layer.succeedContext(yield* databaseWithAThread))),
  )

  return {
    subscriptions: Context.get(context, Subscriptions),
    eventLog: Context.get(context, EventLog),
    transcripts: Context.get(context, Transcripts),
    usersTurn: (yield* startUsersTurn.pipe(Effect.provide(context)))!,
  }
})

const endTurn = Effect.fnUntraced(function* (transcripts: Transcripts["Service"], turnId: string) {
  yield* transcripts.save("thread", [
    TurnEnded.make({ turnId, ended: { at: yield* DateTime.now, ending: TurnDone.make({}) } }),
  ])
})

const startUpdate = Effect.fnUntraced(function* (transcripts: Transcripts["Service"]) {
  yield* transcripts.startIfIdle(
    "thread",
    { message: "", images: [], feedback: [], context: Update.make({ subscriptions: [] }) },
    () => Effect.void,
  )

  return (yield* transcripts.runningTurn("thread"))!
})

const beginByItself = Effect.fnUntraced(function* (transcripts: Transcripts["Service"]) {
  yield* transcripts.save("thread", [
    TurnStarted.make({
      turnId: "began-by-itself",
      message: "",
      images: [],
      context: null,
      feedback: [],
      sentAt: yield* DateTime.now,
    }),
  ])
})

const askedIn = (turnId: string | null) => ({ threadId: "thread", turnId })

const greeterSeven = {
  subject: Effect.succeed(PullRequestSubject.make({ pullRequest: greeter(7) })),
  kinds: ["ChecksFailed" as const],
  note: "Keep it green",
}

it.effect("refuses a Subscription asked for by a Turn Glass has no record of", () =>
  Effect.gen(function* () {
    const { subscriptions, usersTurn } = yield* storeInAUsersTurn

    const unheardOf = yield* subscriptions
      .subscribe(askedIn("a-turn-the-journal-has-not-brought"), greeterSeven)
      .pipe(Effect.flip)

    const betweenTurns = yield* subscriptions
      .subscribe(askedIn(null), greeterSeven)
      .pipe(Effect.flip)

    const asked = yield* subscriptions.subscribe(askedIn(usersTurn), greeterSeven)

    assert.strictEqual(unheardOf.message, refusal.text)
    assert.strictEqual(betweenTurns.message, refusal.text)
    assert.strictEqual(asked.note, "Keep it green")
  }),
)

it.effect(
  "refuses a Subscription asked for by a Turn that ended, though a message started it",
  () =>
    Effect.gen(function* () {
      const { subscriptions, transcripts, usersTurn } = yield* storeInAUsersTurn
      yield* endTurn(transcripts, usersTurn)

      const late = yield* subscriptions
        .subscribe(askedIn(usersTurn), greeterSeven)
        .pipe(Effect.flip)

      assert.strictEqual(late.message, refusal.text)
      assert.deepStrictEqual(yield* subscriptions.list("thread"), [])
    }),
)

it.effect("refuses a Subscription asked for by a Turn that began by itself after an Update", () =>
  Effect.gen(function* () {
    const { subscriptions, transcripts, usersTurn } = yield* storeInAUsersTurn
    yield* endTurn(transcripts, usersTurn)
    yield* endTurn(transcripts, yield* startUpdate(transcripts))
    yield* beginByItself(transcripts)

    const refused = yield* subscriptions
      .subscribe(askedIn("began-by-itself"), greeterSeven)
      .pipe(Effect.flip)

    assert.strictEqual(refused.message, refusal.text)
  }),
)

it.effect("subscribes in a Turn that began by itself before the agent got an Update", () =>
  Effect.gen(function* () {
    const { subscriptions, transcripts, usersTurn } = yield* storeInAUsersTurn
    yield* endTurn(transcripts, usersTurn)
    yield* startUpdate(transcripts)
    yield* beginByItself(transcripts)

    const { note } = yield* subscriptions.subscribe(askedIn("began-by-itself"), greeterSeven)

    assert.strictEqual(note, "Keep it green")
  }),
)

it.effect("refuses to record an Update for a Subscription the user has ended", () =>
  Effect.gen(function* () {
    const { subscriptions, usersTurn } = yield* storeInAUsersTurn
    const { id } = yield* subscriptions.subscribe(askedIn(usersTurn), greeterSeven)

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
    yield* subscriptions.subscribe(askedIn(usersTurn), greeterSeven)

    yield* eventLog.record("github", [
      {
        subject: "glass-demo/greeter#7",
        event: PullRequestClosedEvent.make({
          pullRequest: greeter(7),
          closedAt: DateTime.makeUnsafe("2026-11-20T00:00:00Z"),
        }),
      },
    ])
    yield* subscriptions.subscribe(askedIn(usersTurn), { ...greeterSeven, note: "Again" })

    const [again] = yield* subscriptions.states("thread")

    assert.strictEqual(again?.note, "Again")
    assert.strictEqual(again?.deliveredThrough, yield* eventLog.latestId)
  }),
)

it.effect("follows from the moment asked, though an Event arrives before Glass saves it", () =>
  Effect.gen(function* () {
    const { subscriptions, eventLog } = yield* storeInAUsersTurn

    const finish = Effect.gen(function* () {
      yield* TestClock.adjust("1 second")
      const endedAt = yield* DateTime.now
      yield* eventLog.record("glass", [
        {
          subject: "started",
          event: ThreadFinishedEvent.make({ threadId: "started", name: "Started", endedAt }),
        },
      ])

      return yield* eventLog.latestId
    })

    const before = yield* finish
    const since = yield* DateTime.now
    yield* finish
    yield* subscriptions.follow("thread", {
      subject: ThreadSubject.make({ threadId: "started" }),
      kinds: ["ThreadFinished"],
      note: "",
      since,
    })

    const [followed] = yield* subscriptions.states("thread")

    assert.strictEqual(followed?.deliveredThrough, before)
  }),
)

it.effect(
  "following a Lead again waits for the reply to the newer message, keeping its cursor",
  () =>
    Effect.gen(function* () {
      const { subscriptions } = yield* storeInAUsersTurn
      const lead = ThreadSubject.make({ threadId: "lead" })

      const followAt = (since: DateTime.Utc, note: string) =>
        subscriptions.follow("asker", {
          subject: lead,
          kinds: ["ThreadFinished"],
          note,
          since,
          untilReply: true,
        })

      const first = yield* DateTime.now
      yield* followAt(first, "First")
      const [once] = yield* subscriptions.states("asker")
      yield* TestClock.adjust("1 minute")
      const second = yield* DateTime.now
      yield* followAt(second, "Second")
      yield* subscriptions.follow("asker", {
        subject: ThreadSubject.make({ threadId: "worker" }),
        kinds: ["ThreadFinished"],
        note: "",
        since: second,
      })

      const [again, worker] = yield* subscriptions.states("asker")

      assert.deepStrictEqual(once?.replyAfter, first)
      assert.deepStrictEqual(again?.replyAfter, second)
      assert.strictEqual(again?.note, "Second")
      assert.strictEqual(again?.deliveredThrough, once?.deliveredThrough)
      assert.strictEqual(worker?.replyAfter, null)
    }),
)
