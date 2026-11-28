import { assert, it } from "@effect/vitest"
import { ScheduleDueEvent, type Turn, WakesGlobalChat, WakesThread } from "@glass/contracts"
import { type Clock, DateTime, Duration, Effect, Option, Predicate, Schema, Stream } from "effect"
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

const NOW = "2026-11-28T17:00:00Z"

const scheduleCall = (args: Schema.JsonObject) => glassCall("schedule", args)

const epoch = (iso: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso))

const due = (iso: string, late: boolean) =>
  ScheduleDueEvent.make({ dueAt: DateTime.makeUnsafe(iso), late })

const sleepingDevice = (timers: TestClock.TestClock) => {
  let slept = 0

  const wallMillis = () => timers.currentTimeMillisUnsafe() + slept

  const wallNanos = () => timers.currentTimeNanosUnsafe() + BigInt(slept) * 1_000_000n

  const clock: Clock.Clock = Object.assign(Object.create(timers), {
    currentTimeMillisUnsafe: wallMillis,
    currentTimeMillis: Effect.sync(wallMillis),
    currentTimeNanosUnsafe: wallNanos,
    currentTimeNanos: Effect.sync(wallNanos),
  })

  const sleep = (input: Duration.Input) =>
    Effect.sync(() => {
      slept += Duration.toMillis(Duration.fromInputUnsafe(input))
    })

  return { clock, sleep }
}

const scheduledFixture = Effect.gen(function* () {
  vi.stubEnv("TZ", "America/Los_Angeles")
  const clock = yield* TestClock.make()
  yield* clock.setTime(epoch(NOW))
  const device = sleepingDevice(clock)
  const f = yield* threadsFixtureWith({ clock: device.clock })

  return { ...f, clock, sleepDevice: device.sleep }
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

const subscriptionsWhen = (f: Fixture, threadId: string, count: number) =>
  f.client.WatchSubscriptions({ threadId }).pipe(
    Stream.filter((subscriptions) => subscriptions.length === count),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

it.live(
  "an in Schedule starts an Update once its time comes, giving the note as the request, then ends",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const thread = yield* f.start(
        scheduleCall({ note: "Check whether CI is through", in: "20 minutes" }),
      )

      const [scheduled] = yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsWhen(f, thread.id, 1)

      yield* f.clock.adjust("20 minutes")
      const [, update] = yield* f.transcript(thread.id, settled(2))
      yield* subscriptionsWhen(f, thread.id, 0)

      assert.strictEqual(calledBy(scheduled).status, "done")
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
  "a Schedule whose time passed while the device slept comes due once the clock notices, marked late",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const thread = yield* f.start(
        scheduleCall({ note: "Look at the PR again", at: "2026-11-28T10:00" }),
      )

      const [scheduled] = yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsWhen(f, thread.id, 1)

      yield* f.sleepDevice("269 minutes")
      yield* f.clock.adjust("1 minute")
      const [, update] = yield* f.transcript(thread.id, settled(2))

      assert.include(calledBy(scheduled).text, "2026-11-28T10:00:00.000-08:00")
      assert.deepStrictEqual(scheduleTold(update), [
        { note: "Look at the PR again", events: [due("2026-11-28T18:00:00Z", true)] },
      ])
      assert.deepStrictEqual(update?.sentAt, DateTime.makeUnsafe("2026-11-28T21:30:00Z"))
      assert.include(updateText(update), "late")
      assert.notInclude(updateText(update), "checks passing after they failed")
    }),
)

it.live(
  "a one-off whose time passed while the backend was down comes due once after it starts",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture
      const thread = yield* f.start(scheduleCall({ note: "Look again", at: "2026-11-28T10:00" }))
      yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsWhen(f, thread.id, 1)

      yield* f.quit
      yield* f.clock.setTime(epoch("2026-11-29T17:00:00Z"))
      const relaunched = yield* f.launch
      const [, update] = yield* f.transcript(thread.id, settled(2), relaunched)

      assert.deepStrictEqual(scheduleTold(update), [
        { note: "Look again", events: [due("2026-11-28T18:00:00Z", true)] },
      ])
    }),
)

it.live("a restart right after a Schedule comes due tells it once", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture
    const thread = yield* f.start(scheduleCall({ note: "Look again", in: "20 minutes" }))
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
    const relaunched = yield* f.launch
    yield* f.release("busy")
    const [, , update] = yield* f.transcript(thread.id, settled(3), relaunched)

    assert.deepStrictEqual(scheduleTold(update), [
      { note: "Look again", events: [due("2026-11-28T17:20:00Z", false)] },
    ])
  }),
)

it.live("refuses an at that has passed, an in that isn't positive, and a call from an Update", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture
    const thread = yield* f.start(scheduleCall({ note: "Look again", at: "2026-11-28T08:59" }))
    const [passed] = yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, scheduleCall({ note: "Look again", in: "0 minutes" }))
    const [, empty] = yield* f.transcript(thread.id, settled(2))
    const again = JSON.stringify({ note: "Again", in: "5 minutes" })
    yield* f.send(
      thread.id,
      scheduleCall({ note: `Check CI\non-update:schedule ${again}`, in: "20 minutes" }),
    )
    yield* f.transcript(thread.id, settled(3))

    yield* f.clock.adjust("20 minutes")
    const [, , , update] = yield* f.transcript(thread.id, settled(4))
    yield* subscriptionsWhen(f, thread.id, 0)

    assert.strictEqual(calledBy(passed).status, "failed")
    assert.include(calledBy(passed).text, "has passed")
    assert.strictEqual(calledBy(empty).status, "failed")
    assert.strictEqual(calledBy(update).status, "failed")
    assert.include(calledBy(update).text, "Only a Turn a message started")
  }),
)

it.live("a Schedule set in the Global chat wakes it after Start fresh", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture
    yield* sendGlobal(f.client, scheduleCall({ note: "Go through my PRs", in: "1 hour" }))
    const [scheduled] = yield* globalTurns(f.client, settled(1))
    yield* sendGlobal(f.client, glassCall("list_subscriptions", {}))
    const [, listed] = yield* globalTurns(f.client, settled(2))

    yield* f.client.StartGlobalChatFresh()
    yield* f.clock.adjust("1 hour")
    const [update] = yield* globalTurns(f.client, settled(1))

    assert.strictEqual(calledBy(scheduled).status, "done")
    assert.include(calledBy(listed).text, "Go through my PRs")
    assert.include(calledBy(listed).text, "2026-11-28T18:00:00.000Z")
    assert.deepStrictEqual(scheduleTold(update), [
      { note: "Go through my PRs", events: [due("2026-11-28T18:00:00Z", false)] },
    ])
  }),
)

it.live("a Sandbox Thread's Schedule starts an Update in the Sandbox", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture
    const thread = yield* f.startSandbox(scheduleCall({ note: "Look again", in: "20 minutes" }))
    yield* f.transcript(thread.id, settled(1))

    yield* f.clock.adjust("20 minutes")
    const [, update] = yield* f.transcript(thread.id, settled(2))

    assert.deepStrictEqual(scheduleTold(update), [
      { note: "Look again", events: [due("2026-11-28T17:20:00Z", false)] },
    ])
  }),
)

it.live(
  "removing a Thread removes its Schedules, and the Event log lists the ones that came due",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture
      const removed = yield* f.start(scheduleCall({ note: "Gone", in: "20 minutes" }))
      yield* f.transcript(removed.id, settled(1))
      const kept = yield* f.start(scheduleCall({ note: "Kept", in: "20 minutes" }))
      yield* f.transcript(kept.id, settled(1))
      yield* f.client.RemoveThread({ threadId: removed.id })

      yield* f.clock.adjust("20 minutes")
      yield* f.transcript(kept.id, settled(2))
      const events = yield* (yield* eventsTool(f)).events()

      assert.deepStrictEqual(events.filter(Predicate.isTagged("ScheduleDue")), [
        due("2026-11-28T17:20:00Z", false),
      ])
    }),
)

it.live(
  "Settings watches every Schedule with whom it wakes and when it is next due, as they are added, delivered, ended, and removed with their Thread",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture
      const soon = yield* f.start(scheduleCall({ note: "Check CI\nThen fix it", in: "20 minutes" }))
      yield* f.transcript(soon.id, settled(1))
      const later = yield* f.start(scheduleCall({ note: "Look again", in: "2 hours" }))
      yield* f.transcript(later.id, settled(1))
      yield* sendGlobal(f.client, scheduleCall({ note: "Go through my PRs", in: "1 hour" }))
      yield* globalTurns(f.client, settled(1))

      const schedulesWhen = (count: number) =>
        f.client.WatchSchedules().pipe(
          Stream.filter((schedules) => schedules.length === count),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.map((schedules) =>
            schedules.map(({ subscription, wakes, nextDue }) => ({
              note: subscription.note,
              wakes,
              nextDue: DateTime.formatIso(nextDue),
            })),
          ),
        )

      const added = yield* schedulesWhen(3)

      yield* f.clock.adjust("20 minutes")
      yield* f.transcript(soon.id, settled(2))
      const delivered = yield* schedulesWhen(2)

      const globalSchedule = (yield* f.client.WatchSchedules().pipe(Stream.runHead))
        .pipe(Option.getOrThrow)
        .find(({ wakes }) => Predicate.isTagged(wakes, "GlobalChat"))!.subscription

      yield* f.client.EndSubscription({
        threadId: globalSchedule.subscriber,
        subscriptionId: globalSchedule.id,
      })
      const ended = yield* schedulesWhen(1)

      yield* f.client.RemoveThread({ threadId: later.id })
      const removed = yield* schedulesWhen(0)

      assert.deepStrictEqual(added, [
        {
          note: "Check CI\nThen fix it",
          wakes: WakesThread.make({ name: soon.name }),
          nextDue: "2026-11-28T17:20:00.000Z",
        },
        {
          note: "Go through my PRs",
          wakes: WakesGlobalChat.make({}),
          nextDue: "2026-11-28T18:00:00.000Z",
        },
        {
          note: "Look again",
          wakes: WakesThread.make({ name: later.name }),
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
