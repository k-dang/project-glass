import { assert, it } from "@effect/vitest"
import {
  ChecksPassedEvent,
  EverySchedule,
  type Event,
  LoggedEvent,
  OnceSchedule,
  PullRequestMergedEvent,
  PullRequestRef,
  PullRequestSubject,
  ScheduleDueEvent,
  ScheduleSubject,
  isSchedule,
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

const stateOf = (
  subject: SubscriptionSubject,
  overrides: Partial<SubscriptionState> = {},
): SubscriptionState => ({
  id: "subscription",
  subscriber: "thread",
  source: subjectSource(subject),
  subject,
  subjectKey: subjectKey(subject),
  kinds: isSchedule(subject) ? ["ScheduleDue"] : ["PullRequestMerged"],
  note: "Look after it",
  deliveredThrough: 1,
  updatesInARow: 0,
  afterMessage: "message-turn",
  dueAfter: isSchedule(subject) ? CREATED : null,
  createdAt: CREATED,
  ...overrides,
})

const logged = (id: number, subject: SubscriptionSubject, event: Event) => ({
  subject: subjectKey(subject),
  logged: new LoggedEvent({ id, source: subjectSource(subject), occurredAt: NOW, event }),
})

const passed = ChecksPassedEvent.make({ pullRequest, head: "abc" })

const merged = PullRequestMergedEvent.make({ pullRequest, mergedAt: NOW })

const due = ScheduleDueEvent.make({ dueAt: NOW, late: false })

it("is up to date with nothing past its cursor, its own or another subject's", () => {
  const { standing } = pendingFor(
    stateOf(onThePullRequest),
    [logged(1, onThePullRequest, merged), logged(2, everyHour, due)],
    "message-turn",
    NOW,
  )

  assert.strictEqual(standing._tag, "UpToDate")
})

it("passes over Events it didn't ask for, keeping its count", () => {
  const { standing } = pendingFor(
    stateOf(onThePullRequest, { updatesInARow: 2 }),
    [logged(2, onThePullRequest, passed), logged(3, onThePullRequest, passed)],
    "message-turn",
    NOW,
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
    stateOf(everyHour, { updatesInARow: 1 }),
    [dueEvent],
    "message-turn",
    NOW,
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
  const atTheLimit = stateOf(onThePullRequest, { updatesInARow: GIVES_UP_AFTER })
  const events = [logged(2, onThePullRequest, merged)]

  const gaveUp = pendingFor(atTheLimit, events, "message-turn", NOW)
  const afterMessage = pendingFor(atTheLimit, events, "later-message-turn", NOW)

  assert.strictEqual(gaveUp.standing._tag, "GaveUp")
  assert.deepStrictEqual(deliveredOf([gaveUp]), [])
  assert.strictEqual(afterMessage.updatesInARow, 0)
  assert.strictEqual(afterMessage.standing._tag, "Tells")
})

it("never gives up on a Schedule", () => {
  const { standing } = pendingFor(
    stateOf(everyHour, { updatesInARow: GIVES_UP_AFTER + 5 }),
    [logged(2, everyHour, due)],
    "message-turn",
    NOW,
  )

  assert.strictEqual(standing._tag, "Tells")
})

it("ends on a final Event, told or passed over, and a one-off Schedule ends once told", () => {
  const mergedTold = pendingFor(
    stateOf(onThePullRequest),
    [logged(2, onThePullRequest, merged)],
    null,
    NOW,
  )

  const mergedPassedOver = pendingFor(
    stateOf(onThePullRequest, { kinds: ["ChecksFailed"] }),
    [logged(2, onThePullRequest, merged)],
    null,
    NOW,
  )

  const onceTold = pendingFor(stateOf(once), [logged(2, once, due)], null, NOW)

  assert.deepStrictEqual(
    deliveredOf([mergedTold, mergedPassedOver, onceTold]).map(({ next }) => next),
    [Ends(), Ends(), Ends()],
  )
  assert.deepStrictEqual(
    [mergedTold, mergedPassedOver, onceTold].map(({ standing }) => standing._tag),
    ["Tells", "PassesOver", "Tells"],
  )
})
