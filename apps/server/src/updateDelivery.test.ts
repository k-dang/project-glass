import { assert, it } from "@effect/vitest"
import {
  EverySchedule,
  type Event,
  LoggedEvent,
  MergeConflictEvent,
  OnceSchedule,
  PullRequestMergedEvent,
  PullRequestRef,
  PullRequestSubject,
  ScheduleDueEvent,
  ScheduleSubject,
  ThreadAskedEvent,
  ThreadFinishedEvent,
  ThreadPullRequestMergedEvent,
  ThreadSubject,
  UserCommentEvent,
  type SubscriptionSubject,
  subjectKey,
  subjectSource,
} from "@glass/contracts"
import { DateTime, Duration } from "effect"
import type { SubscriptionState } from "./Subscriptions"
import {
  Continues,
  deliveredOf,
  Ends,
  GIVES_UP_AFTER,
  PassesOver,
  pendingFor,
  Tells,
} from "./updateDelivery"

const CREATED = DateTime.makeUnsafe("2026-11-28T17:00:00Z")

const NOW = DateTime.makeUnsafe("2026-11-28T18:00:00Z")

const pullRequest = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

const onThePullRequest = PullRequestSubject.make({ pullRequest })

const everyHour = ScheduleSubject.make({
  id: "hourly",
  when: EverySchedule.make({ interval: Duration.hours(1) }),
})

const once = ScheduleSubject.make({ id: "once", when: OnceSchedule.make({ at: NOW }) })

type Overrides = Partial<Pick<SubscriptionState, "updatesInARow" | "kinds">>

const common = {
  id: "subscription",
  subscriber: "thread",
  note: "Look after it",
  deliveredThrough: 1,
  updatesInARow: 0,
  afterMessage: "message-turn",
  replyAfter: null,
  createdAt: CREATED,
}

const scheduleState = (subject: ScheduleSubject, overrides: Overrides = {}): SubscriptionState => ({
  ...common,
  source: "clock",
  subject,
  subjectKey: subjectKey(subject),
  kinds: ["ScheduleDue"],
  dueAfter: CREATED,
  ...overrides,
})

const pullRequestState = (overrides: Overrides = {}): SubscriptionState => ({
  ...common,
  source: "github",
  subject: onThePullRequest,
  subjectKey: subjectKey(onThePullRequest),
  kinds: ["PullRequestMerged"],
  dueAfter: null,
  ...overrides,
})

const logged = (id: number, subject: SubscriptionSubject, event: Event) => ({
  subject: subjectKey(subject),
  logged: new LoggedEvent({ id, source: subjectSource(subject), occurredAt: NOW, event }),
})

const conflict = MergeConflictEvent.make({ pullRequest, base: "abc" })

const merged = PullRequestMergedEvent.make({ pullRequest, mergedAt: NOW })

const due = ScheduleDueEvent.make({ dueAt: NOW, late: false })

it("is up to date with nothing past its cursor, its own or another subject's", () => {
  const { standing } = pendingFor(
    pullRequestState(),
    [logged(1, onThePullRequest, merged), logged(2, everyHour, due)],
    "message-turn",
    NOW,
    false,
  )

  assert.strictEqual(standing._tag, "UpToDate")
})

it("passes over Events it didn't ask for, keeping its count", () => {
  const { standing } = pendingFor(
    pullRequestState({ updatesInARow: 2 }),
    [logged(2, onThePullRequest, conflict), logged(3, onThePullRequest, conflict)],
    "message-turn",
    NOW,
    false,
  )

  assert.deepStrictEqual(
    standing,
    PassesOver({
      next: Continues({
        progress: {
          deliveredThrough: 3,
          updatesInARow: 2,
          afterMessage: "message-turn",
          dueAfter: null,
        },
      }),
    }),
  )
})

it("tells a waking Event, counting it after the last message and counting on from now", () => {
  const dueEvent = logged(2, everyHour, due)

  const { standing } = pendingFor(
    scheduleState(everyHour, { updatesInARow: 1 }),
    [dueEvent],
    "message-turn",
    NOW,
    false,
  )

  assert.deepStrictEqual(
    standing,
    Tells({
      events: [dueEvent.logged],
      next: Continues({
        progress: {
          deliveredThrough: 2,
          updatesInARow: 2,
          afterMessage: "message-turn",
          dueAfter: NOW,
        },
      }),
    }),
  )
})

it("gives up at the limit and holds its Events, until a message reaches the subscriber", () => {
  const atTheLimit = pullRequestState({ updatesInARow: GIVES_UP_AFTER })
  const events = [logged(2, onThePullRequest, merged)]

  const gaveUp = pendingFor(atTheLimit, events, "message-turn", NOW, false)
  const afterMessage = pendingFor(atTheLimit, events, "later-message-turn", NOW, false)

  assert.strictEqual(gaveUp.standing._tag, "GaveUp")
  assert.deepStrictEqual(deliveredOf([gaveUp]), [])
  assert.strictEqual(afterMessage.updatesInARow, 0)
  assert.strictEqual(afterMessage.standing._tag, "Tells")
})

it("never gives up on a Thread", () => {
  const thread = ThreadSubject.make({ threadId: "started" })

  const finished = logged(
    2,
    thread,
    ThreadFinishedEvent.make({ threadId: "started", name: "Started", endedAt: NOW }),
  )

  const { standing } = pendingFor(
    {
      ...common,
      source: "glass",
      subject: thread,
      subjectKey: subjectKey(thread),
      kinds: ["ThreadFinished"],
      dueAfter: null,
      updatesInARow: GIVES_UP_AFTER,
    },
    [finished],
    "message-turn",
    NOW,
    false,
  )

  assert.strictEqual(standing._tag, "Tells")
})

const commented = logged(
  3,
  onThePullRequest,
  UserCommentEvent.make({
    pullRequest,
    id: "IC_1",
    body: "Pin the linter",
    postedAt: NOW,
    reviewThread: null,
  }),
)

it("counts again from a comment of the user's it passes over", () => {
  const { standing } = pendingFor(
    pullRequestState({ updatesInARow: GIVES_UP_AFTER }),
    [commented],
    "message-turn",
    NOW,
    false,
  )

  assert.deepStrictEqual(
    standing,
    PassesOver({
      next: Continues({
        progress: {
          deliveredThrough: 3,
          updatesInARow: 0,
          afterMessage: "message-turn",
          dueAfter: null,
        },
      }),
    }),
  )
})

it("tells what it held back once the user comments on the PR, counting from there", () => {
  const conflictEvent = logged(2, onThePullRequest, conflict)

  const { standing } = pendingFor(
    pullRequestState({
      updatesInARow: GIVES_UP_AFTER,
      kinds: ["MergeConflict", "UserComment"],
    }),
    [conflictEvent, commented],
    "message-turn",
    NOW,
    false,
  )

  assert.deepStrictEqual(
    standing,
    Tells({
      events: [conflictEvent.logged, commented.logged],
      next: Continues({
        progress: {
          deliveredThrough: 3,
          updatesInARow: 1,
          afterMessage: "message-turn",
          dueAfter: null,
        },
      }),
    }),
  )
})

it("never gives up on a Schedule", () => {
  const { standing } = pendingFor(
    scheduleState(everyHour, { updatesInARow: GIVES_UP_AFTER + 5 }),
    [logged(2, everyHour, due)],
    "message-turn",
    NOW,
    false,
  )

  assert.strictEqual(standing._tag, "Tells")
})

it("ends on a final Event, told or passed over, and a one-off Schedule ends once told", () => {
  const mergedTold = pendingFor(
    pullRequestState(),
    [logged(2, onThePullRequest, merged)],
    null,
    NOW,
    false,
  )

  const mergedPassedOver = pendingFor(
    pullRequestState({ kinds: ["ChecksFailed"] }),
    [logged(2, onThePullRequest, merged)],
    null,
    NOW,
    false,
  )

  const onceTold = pendingFor(scheduleState(once), [logged(2, once, due)], null, NOW, false)

  assert.deepStrictEqual(
    deliveredOf([mergedTold, mergedPassedOver, onceTold]).map(({ next }) => next),
    [Ends(), Ends(), Ends()],
  )
  assert.deepStrictEqual(
    [mergedTold, mergedPassedOver, onceTold].map(({ standing }) => standing._tag),
    ["Tells", "PassesOver", "Tells"],
  )
})

it("passes over a merge into the subscriber's own Done Issue, but tells anyone else", () => {
  const thread = ThreadSubject.make({ threadId: "worker" })

  const following: SubscriptionState = {
    ...common,
    source: "glass",
    subject: thread,
    subjectKey: subjectKey(thread),
    kinds: ["ThreadPullRequestMerged"],
    dueAfter: null,
  }

  const mergeInto = (doneIssueOf: string) =>
    logged(
      2,
      thread,
      ThreadPullRequestMergedEvent.make({
        threadId: "worker",
        name: "Greet",
        pullRequest,
        mergedAt: NOW,
        doneIssueOf,
      }),
    )

  const standingAfter = (lead: string) =>
    pendingFor(following, [mergeInto(lead)], "message-turn", NOW, false).standing._tag

  assert.strictEqual(standingAfter(following.subscriber), "PassesOver")
  assert.strictEqual(standingAfter("another-lead"), "Tells")
})

it("passes over a finish while its plan waits on the user, but tells once it doesn't", () => {
  const thread = ThreadSubject.make({ threadId: "planner" })

  const following: SubscriptionState = {
    ...common,
    source: "glass",
    subject: thread,
    subjectKey: subjectKey(thread),
    kinds: ["ThreadFinished"],
    dueAfter: null,
  }

  const finish = ThreadFinishedEvent.make({ threadId: "planner", name: "Plan it", endedAt: NOW })

  const standingAfter = (event: Event) =>
    pendingFor(following, [logged(2, thread, event)], "message-turn", NOW, false).standing._tag

  assert.strictEqual(
    standingAfter({ ...finish, planOnIssueOf: following.subscriber }),
    "PassesOver",
  )
  assert.strictEqual(standingAfter({ ...finish, planOnIssueOf: "another-lead" }), "Tells")
  assert.strictEqual(standingAfter(finish), "Tells")
})

it("ends a Subscription until a reply once the Thread finishes after the message, but not when it only asks", () => {
  const lead = ThreadSubject.make({ threadId: "lead" })

  const untilReply: SubscriptionState = {
    ...common,
    subscriber: "thread",
    source: "glass",
    subject: lead,
    subjectKey: subjectKey(lead),
    kinds: ["ThreadAsked", "ThreadFinished"],
    replyAfter: CREATED,
    dueAfter: null,
  }

  const asked = logged(
    2,
    lead,
    ThreadAskedEvent.make({ threadId: "lead", name: "Billing", requestId: "ask", questions: [] }),
  )

  const finished = logged(
    3,
    lead,
    ThreadFinishedEvent.make({ threadId: "lead", name: "Billing", endedAt: NOW }),
  )

  const nextAfter = (subscription: SubscriptionState, events: ReadonlyArray<typeof asked>) =>
    deliveredOf([pendingFor(subscription, events, "message-turn", NOW, false)]).map(
      ({ next }) => next._tag,
    )

  assert.deepStrictEqual(nextAfter(untilReply, [asked]), ["Continues"])
  assert.deepStrictEqual(nextAfter(untilReply, [asked, finished]), ["Ends"])
  assert.deepStrictEqual(nextAfter({ ...untilReply, replyAfter: null }, [finished]), ["Continues"])
  assert.deepStrictEqual(
    nextAfter({ ...untilReply, replyAfter: DateTime.add(NOW, { minutes: 1 }) }, [finished]),
    ["Continues"],
  )
})

it("tells a Settled subscriber only that its PR merged or closed, and ends each Subscription an Event reaches", () => {
  const asking = pullRequestState({ kinds: ["MergeConflict", "PullRequestMerged"] })

  const mergedTold = pendingFor(
    asking,
    [logged(2, onThePullRequest, conflict), logged(3, onThePullRequest, merged)],
    "message-turn",
    NOW,
    true,
  )

  const passedOver = pendingFor(
    asking,
    [logged(2, onThePullRequest, conflict)],
    "message-turn",
    NOW,
    true,
  )

  const dueOver = pendingFor(
    scheduleState(everyHour),
    [logged(2, everyHour, due)],
    "message-turn",
    NOW,
    true,
  )

  const upToDate = pendingFor(asking, [], "message-turn", NOW, true)

  const pastTheLimit = pendingFor(
    pullRequestState({ updatesInARow: GIVES_UP_AFTER }),
    [logged(2, onThePullRequest, merged)],
    "message-turn",
    NOW,
    true,
  )

  assert.deepStrictEqual(
    [mergedTold, passedOver, dueOver, upToDate, pastTheLimit].map(({ standing }) => standing._tag),
    ["Tells", "PassesOver", "PassesOver", "UpToDate", "Tells"],
  )
  assert.deepStrictEqual(
    mergedTold.standing,
    Tells({ events: [logged(3, onThePullRequest, merged).logged], next: Ends() }),
  )
  assert.deepStrictEqual(
    deliveredOf([mergedTold, passedOver, dueOver, pastTheLimit]).map(({ next }) => next),
    [Ends(), Ends(), Ends(), Ends()],
  )
})
