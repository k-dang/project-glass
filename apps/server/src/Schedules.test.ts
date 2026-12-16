import { assert, it } from "@effect/vitest"
import { ScheduleDueEvent, subjectKey, type Turn } from "@glass/contracts"
import { DateTime, Effect, Predicate, Schema } from "effect"
import { TestClock } from "effect/testing"
import { vi } from "vite-plus/test"
import { eventually } from "../test/eventually"
import { eventsTool } from "../test/pullRequestUpdates"
import {
  calledBy,
  globalTurns,
  glassCall,
  holding,
  sendGlobal,
  settled,
  threadsFixtureWith,
} from "../test/threadsFixture"
import { until } from "../test/until"

const NOW = "2026-11-28T17:00:00Z"

const scheduleCall = (args: Schema.JsonObject) => glassCall("schedule", args)

const epoch = (iso: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso))

const due = (iso: string, late: boolean) =>
  ScheduleDueEvent.make({ dueAt: DateTime.makeUnsafe(iso), late })

const scheduledFixture = Effect.gen(function* () {
  vi.stubEnv("TZ", "America/Los_Angeles")
  const clock = yield* TestClock.make()
  yield* clock.setTime(epoch(NOW))

  return { ...(yield* threadsFixtureWith({ clock })), clock }
})

const scheduleTold = (turn: Turn | undefined) =>
  Predicate.isTagged(turn?.context, "Update")
    ? turn.context.subscriptions.flatMap(({ subject, note, events }) =>
        Predicate.isTagged(subject, "Schedule")
          ? [{ note, events: events.map(({ event }) => event) }]
          : [],
      )
    : undefined

const updateText = (turn: Turn | undefined) =>
  turn?.parts.flatMap((part) =>
    Predicate.isTagged(part, "Text") && part.text.includes("<glass_update>") ? [part.text] : [],
  )[0] ?? ""

type Fixture = Effect.Success<typeof scheduledFixture>

const subscriptionsWhen = (f: Fixture, threadId: string, count: number, backend = f.client) =>
  until(
    backend.WatchSubscriptions({ subscriber: threadId }),
    (subscriptions) => subscriptions.length === count,
    `${count} Subscriptions for ${threadId}`,
  )

it.live(
  "an in Schedule, refused with two kinds of time at once, starts an Update once its time comes, giving the note as the request, then ends",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const thread = yield* f.start(
        scheduleCall({ note: "Check", when: { in: "20 minutes", every: "1 hour" } }),
      )

      const [refused] = yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsWhen(f, thread.id, 0)
      yield* f.send(
        thread.id,
        scheduleCall({ note: "Check whether CI is through", when: { in: "20 minutes" } }),
      )

      const [, scheduled] = yield* f.transcript(thread.id, settled(2))
      yield* subscriptionsWhen(f, thread.id, 1)

      yield* f.clock.adjust("20 minutes")
      const [, , update] = yield* f.transcript(thread.id, settled(3))
      yield* subscriptionsWhen(f, thread.id, 0)

      assert.strictEqual(calledBy(refused).status, "failed")
      assert.strictEqual(calledBy(scheduled).status, "done", calledBy(scheduled).text)
      assert.include(calledBy(scheduled).text, "2026-11-28T09:20:00.000-08:00")
      assert.deepStrictEqual(scheduleTold(update), [
        {
          note: "Check whether CI is through",
          events: [due("2026-11-28T17:20:00Z", false)],
        },
      ])
      assert.include(updateText(update), "2026-11-28T09:20:00.000-08:00")
      assert.include(updateText(update), "Check whether CI is through")
    }),
)

it.live(
  "a one-off whose time passed while the backend was down comes due once after it starts",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const thread = yield* f.start(
        scheduleCall({ note: "Look again", when: { at: "2026-11-28T10:00" } }),
      )

      yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsWhen(f, thread.id, 1)

      yield* f.quit
      yield* f.clock.setTime(epoch("2026-11-29T17:00:00Z"))
      const relaunched = yield* f.restart
      const [, update] = yield* f.transcript(thread.id, settled(2), relaunched)

      assert.deepStrictEqual(scheduleTold(update), [
        { note: "Look again", events: [due("2026-11-28T18:00:00Z", true)] },
      ])
      assert.include(updateText(update), "late")
    }),
)

it.live("a restart right after a Schedule comes due tells it once", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture
    const thread = yield* f.start(scheduleCall({ note: "Look again", when: { in: "20 minutes" } }))
    yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, "hold:busy")
    yield* f.transcript(thread.id, holding)
    const recent = yield* eventsTool(f)

    yield* f.clock.adjust("20 minutes")
    yield* eventually(
      recent
        .events()
        .pipe(
          Effect.flatMap((events) =>
            events.some(Predicate.isTagged("ScheduleDue")) ? Effect.void : Effect.fail("not yet"),
          ),
        ),
    )
    yield* f.quit
    const relaunched = yield* f.restart
    yield* f.release("busy")
    const [, , update] = yield* f.transcript(thread.id, settled(3), relaunched)

    assert.deepStrictEqual(scheduleTold(update), [
      { note: "Look again", events: [due("2026-11-28T17:20:00Z", false)] },
    ])
  }),
)

it.live("a Schedule set in the Global chat starts an Update there after Start fresh", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture
    yield* sendGlobal(f.client, scheduleCall({ note: "Go through my PRs", when: { in: "1 hour" } }))
    const [scheduled] = yield* globalTurns(f.client, settled(1))
    yield* sendGlobal(f.client, glassCall("list_subscriptions", {}))
    const [, listed] = yield* globalTurns(f.client, settled(2))

    yield* f.client.StartGlobalChatFresh()
    yield* f.clock.adjust("1 hour")
    const [update] = yield* globalTurns(f.client, settled(1))

    assert.strictEqual(calledBy(scheduled).status, "done", calledBy(scheduled).text)
    assert.include(calledBy(listed).text, "Go through my PRs")
    assert.include(calledBy(listed).text, "2026-11-28T18:00:00.000Z")
    assert.deepStrictEqual(scheduleTold(update), [
      {
        note: "Go through my PRs",
        events: [due("2026-11-28T18:00:00Z", false)],
      },
    ])
  }),
)

it.live(
  "an every Schedule while the Thread is busy gives one Update after the Turn, then counts on from it",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const thread = yield* f.start(
        scheduleCall({ note: "Check the deploy", when: { every: "10 minutes" } }),
      )

      const [scheduled] = yield* f.transcript(thread.id, settled(1))
      yield* f.send(thread.id, "hold:busy")
      yield* f.transcript(thread.id, holding)

      yield* f.clock.adjust("25 minutes")
      yield* f.release("busy")
      const [, , first] = yield* f.transcript(thread.id, settled(3))
      yield* f.clock.adjust("10 minutes")
      const [, , , second] = yield* f.transcript(thread.id, settled(4))

      assert.strictEqual(calledBy(scheduled).status, "done", calledBy(scheduled).text)
      assert.include(calledBy(scheduled).text, "2026-11-28T09:10:00.000-08:00")
      assert.deepStrictEqual(scheduleTold(first), [
        {
          note: "Check the deploy",
          events: [due("2026-11-28T17:10:00Z", false)],
        },
      ])
      assert.deepStrictEqual(scheduleTold(second), [
        {
          note: "Check the deploy",
          events: [due("2026-11-28T17:35:00Z", false)],
        },
      ])
    }),
)

it.live(
  "a repeating Schedule's Update names it and how to end it, and the agent can end it from there",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture
      const end = JSON.stringify({ subscriptionId: "$subscriptionId" })

      const thread = yield* f.start(
        scheduleCall({
          note: `Check the deploy\non-update:end_subscription ${end}`,
          when: { cron: "*/30 * * * *" },
        }),
      )

      const [scheduled] = yield* f.transcript(thread.id, settled(1))
      const [subscription] = yield* subscriptionsWhen(f, thread.id, 1)
      yield* f.send(thread.id, glassCall("list_subscriptions", {}))
      const [, listed] = yield* f.transcript(thread.id, settled(2))

      yield* f.clock.adjust("30 minutes")
      const [, , update] = yield* f.transcript(thread.id, settled(3))
      yield* subscriptionsWhen(f, thread.id, 0)

      assert.include(calledBy(scheduled).text, "2026-11-28T09:30:00.000-08:00")
      assert.include(calledBy(listed).text, '"when":{"_tag":"Cron","line":"*/30 * * * *"}')
      assert.include(calledBy(listed).text, '"nextDue":"2026-11-28T09:30:00.000-08:00"')
      assert.include(updateText(update), subscription!.id)
      assert.notInclude(updateText(update), subjectKey(subscription!.subject))
      assert.include(updateText(update), "end_subscription")
      assert.strictEqual(calledBy(update).status, "done", calledBy(update).text)
    }),
)

it.live(
  "Settings watches every Schedule with its subscriber and when it is next due, as they are added, delivered, ended, and removed with their Thread",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const soon = yield* f.start(
        scheduleCall({ note: "Check CI\nThen fix it", when: { in: "20 minutes" } }),
      )

      yield* f.transcript(soon.id, settled(1))
      const later = yield* f.start(scheduleCall({ note: "Look again", when: { in: "2 hours" } }))
      yield* f.transcript(later.id, settled(1))
      yield* sendGlobal(
        f.client,
        scheduleCall({ note: "Go through my PRs", when: { in: "1 hour" } }),
      )
      yield* globalTurns(f.client, settled(1))

      const schedulesWhen = (count: number) =>
        until(
          f.client.WatchSchedules(),
          (schedules) => schedules.length === count,
          `${count} Schedules`,
        ).pipe(
          Effect.map((schedules) =>
            schedules.map(({ note, subscriber, nextDue }) => ({
              note,
              subscriber: Predicate.isTagged(subscriber, "Thread") ? subscriber.id : "Global chat",
              nextDue: DateTime.formatIso(nextDue),
            })),
          ),
        )

      const added = yield* schedulesWhen(3)

      yield* f.clock.adjust("20 minutes")
      yield* f.transcript(soon.id, settled(2))
      const delivered = yield* schedulesWhen(2)

      const globalSchedule = (yield* until(f.client.WatchSchedules())).find(({ subscriber }) =>
        Predicate.isTagged(subscriber, "GlobalChat"),
      )!

      yield* f.client.EndSubscription({
        subscriber: globalSchedule.subscriber.id,
        subscriptionId: globalSchedule.id,
      })
      const ended = yield* schedulesWhen(1)

      yield* f.client.RemoveThread({ threadId: later.id })
      const removed = yield* schedulesWhen(0)

      assert.deepStrictEqual(added, [
        {
          note: "Check CI\nThen fix it",
          subscriber: soon.id,
          nextDue: "2026-11-28T17:20:00.000Z",
        },
        {
          note: "Go through my PRs",
          subscriber: "Global chat",
          nextDue: "2026-11-28T18:00:00.000Z",
        },
        {
          note: "Look again",
          subscriber: later.id,
          nextDue: "2026-11-28T19:00:00.000Z",
        },
      ])
      assert.deepStrictEqual(
        delivered.map(({ note }) => note),
        ["Go through my PRs", "Look again"],
      )
      assert.deepStrictEqual(
        ended.map(({ note }) => note),
        ["Look again"],
      )
      assert.deepStrictEqual(removed, [])
    }),
)
