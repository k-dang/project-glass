import { assert, it } from "@effect/vitest"
import { ScheduleDueEvent, subjectKey, type Subscription, type Turn } from "@glass/contracts"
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

const scheduledFixtureAt = (now: string) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/Los_Angeles")
    const clock = yield* TestClock.make()
    yield* clock.setTime(epoch(now))
    const device = sleepingDevice(clock)
    const f = yield* threadsFixtureWith({ clock: device.clock })

    return { ...f, clock, sleepDevice: device.sleep }
  })

const scheduledFixture = scheduledFixtureAt(NOW)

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
  backend.WatchSubscriptions({ subscriber: threadId }).pipe(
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
        scheduleCall({ note: "Check whether CI is through", when: { in: "20 minutes" } }),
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
      assert.notInclude(updateText(update), "If nothing needs doing now")
    }),
)

it.live(
  "a Schedule whose time passed while the device slept comes due once the clock notices, marked late",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const thread = yield* f.start(
        scheduleCall({ note: "Look at the PR again", when: { at: "2026-11-28T10:00" } }),
      )

      const [scheduled] = yield* f.transcript(thread.id, settled(1))
      yield* subscriptionsWhen(f, thread.id, 1)

      yield* f.sleepDevice("269 minutes")
      yield* f.clock.adjust("1 minute")
      const [, update] = yield* f.transcript(thread.id, settled(2))

      assert.include(calledBy(scheduled).text, "2026-11-28T10:00:00.000-08:00")
      assert.deepStrictEqual(scheduleTold(update), [
        {
          note: "Look at the PR again",
          events: [due("2026-11-28T18:00:00Z", true)],
        },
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

      const thread = yield* f.start(
        scheduleCall({ note: "Look again", when: { at: "2026-11-28T10:00" } }),
      )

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

    const thread = yield* f.start(
      scheduleCall({ note: "Look again", when: { at: "2026-11-28T08:59" } }),
    )

    const [passed] = yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, scheduleCall({ note: "Look again", when: { in: "0 minutes" } }))
    const [, empty] = yield* f.transcript(thread.id, settled(2))
    const again = JSON.stringify({ note: "Again", when: { in: "5 minutes" } })
    yield* f.send(
      thread.id,
      scheduleCall({
        note: `Check CI\non-update:schedule ${again}`,
        when: { in: "20 minutes" },
      }),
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

    assert.strictEqual(calledBy(scheduled).status, "done")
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

it.live("a Sandbox Thread's Schedule starts an Update in the Sandbox", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture

    const thread = yield* f.startSandbox(
      scheduleCall({ note: "Look again", when: { in: "20 minutes" } }),
    )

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
      const removed = yield* f.start(scheduleCall({ note: "Gone", when: { in: "20 minutes" } }))
      yield* f.transcript(removed.id, settled(1))
      const kept = yield* f.start(scheduleCall({ note: "Kept", when: { in: "20 minutes" } }))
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

      assert.strictEqual(calledBy(scheduled).status, "done")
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

it.live("four Updates of a repeating Schedule with no message from the user all arrive", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture

    const thread = yield* f.start(
      scheduleCall({ note: "Check the deploy", when: { every: "5 minutes" } }),
    )

    yield* f.transcript(thread.id, settled(1))

    for (const count of [2, 3, 4, 5]) {
      yield* f.clock.adjust("5 minutes")
      yield* f.transcript(thread.id, settled(count))
    }

    const turns = yield* f.transcript(thread.id, settled(5))

    assert.deepStrictEqual(
      turns.slice(1).map((turn) => scheduleTold(turn)?.[0]?.events),
      [
        [due("2026-11-28T17:05:00Z", false)],
        [due("2026-11-28T17:10:00Z", false)],
        [due("2026-11-28T17:15:00Z", false)],
        [due("2026-11-28T17:20:00Z", false)],
      ],
    )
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
      assert.strictEqual(calledBy(update).status, "done")
    }),
)

it.live(
  "a cron time noticed within ten minutes runs, marked late, and one noticed later is skipped for the next",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const thread = yield* f.start(
        scheduleCall({ note: "Go through my PRs", when: { cron: "0 * * * *" } }),
      )

      yield* f.transcript(thread.id, settled(1))

      yield* f.sleepDevice("64 minutes")
      yield* f.clock.adjust("1 minute")
      const [, late] = yield* f.transcript(thread.id, settled(2))
      yield* f.sleepDevice("69 minutes")
      yield* f.clock.adjust("1 minute")
      yield* f.clock.adjust("45 minutes")
      const [, , next] = yield* f.transcript(thread.id, settled(3))

      assert.deepStrictEqual(scheduleTold(late), [
        {
          note: "Go through my PRs",
          events: [due("2026-11-28T18:00:00Z", true)],
        },
      ])
      assert.deepStrictEqual(scheduleTold(next), [
        {
          note: "Go through my PRs",
          events: [due("2026-11-28T20:00:00Z", false)],
        },
      ])
    }),
)

const nextDues = (subscriptions: ReadonlyArray<Subscription>) =>
  subscriptions
    .map(({ note, nextDue }) => [note, nextDue && DateTime.formatIso(nextDue)])
    .toSorted(([a], [b]) => a!.localeCompare(b!))

it.live(
  "after a restart, an every Schedule counts on from the start, and a cron Schedule looks back only at a time after it was added",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture
      const thread = yield* f.start(scheduleCall({ note: "Every", when: { every: "30 minutes" } }))
      yield* f.transcript(thread.id, settled(1))
      yield* f.send(thread.id, scheduleCall({ note: "Hourly", when: { cron: "0 * * * *" } }))
      yield* f.transcript(thread.id, settled(2))

      yield* f.quit
      yield* f.clock.setTime(epoch("2026-11-28T17:40:00Z"))

      const { listed, hourly, every } = yield* Effect.gen(function* () {
        const relaunched = yield* f.launch
        const afterStart = yield* subscriptionsWhen(f, thread.id, 2, relaunched)
        yield* f.clock.adjust("20 minutes")
        const [, , first] = yield* f.transcript(thread.id, settled(3), relaunched)
        yield* f.clock.adjust("10 minutes")
        const [, , , second] = yield* f.transcript(thread.id, settled(4), relaunched)

        return { listed: afterStart, hourly: first, every: second }
      }).pipe(Effect.scoped)

      yield* f.clock.setTime(epoch("2026-11-28T19:05:00Z"))
      const again = yield* f.launch
      const [, , , , lookedBack] = yield* f.transcript(thread.id, settled(5), again)

      assert.deepStrictEqual(nextDues(listed), [
        ["Every", "2026-11-28T18:10:00.000Z"],
        ["Hourly", "2026-11-28T18:00:00.000Z"],
      ])
      assert.deepStrictEqual(scheduleTold(hourly), [
        { note: "Hourly", events: [due("2026-11-28T18:00:00Z", false)] },
      ])
      assert.deepStrictEqual(scheduleTold(every), [
        { note: "Every", events: [due("2026-11-28T18:10:00Z", false)] },
      ])
      assert.deepStrictEqual(scheduleTold(lookedBack), [
        { note: "Hourly", events: [due("2026-11-28T19:00:00Z", true)] },
      ])
    }),
)

it.live("after a restart, a cron Schedule that came due just before lists its next time", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixture
    const thread = yield* f.start(scheduleCall({ note: "Hourly", when: { cron: "0 * * * *" } }))
    yield* f.transcript(thread.id, settled(1))
    yield* f.clock.adjust("60 minutes")
    yield* f.transcript(thread.id, settled(2))

    yield* f.quit
    yield* f.clock.setTime(epoch("2026-11-28T18:05:00Z"))
    const relaunched = yield* f.launch
    const listed = yield* subscriptionsWhen(f, thread.id, 1, relaunched)

    assert.deepStrictEqual(nextDues(listed), [["Hourly", "2026-11-28T19:00:00.000Z"]])
  }),
)

it.live("a cron line stays at its local time across a daylight-saving change", () =>
  Effect.gen(function* () {
    const f = yield* scheduledFixtureAt("2026-10-31T17:00:00Z")

    const thread = yield* f.start(
      scheduleCall({ note: "Morning routine", when: { cron: "0 9 * * *" } }),
    )

    const [scheduled] = yield* f.transcript(thread.id, settled(1))

    yield* f.sleepDevice("1435 minutes")
    yield* f.clock.adjust("5 minutes")
    const [, update] = yield* f.transcript(thread.id, settled(2))

    assert.include(calledBy(scheduled).text, "2026-11-01T09:00:00.000-08:00")
    assert.deepStrictEqual(scheduleTold(update), [
      {
        note: "Morning routine",
        events: [due("2026-11-01T17:00:00Z", false)],
      },
    ])
  }),
)

it.live(
  "refuses an every under five minutes, a cron line that doesn't parse, one that comes due too often or never, one too far off, and two kinds of time at once",
  () =>
    Effect.gen(function* () {
      const f = yield* scheduledFixture

      const refused = (calls: ReadonlyArray<Schema.JsonObject>) =>
        Effect.gen(function* () {
          const thread = yield* f.start(scheduleCall(calls[0]!))

          for (const [index, args] of calls.slice(1).entries()) {
            yield* f.transcript(thread.id, settled(index + 1))
            yield* f.send(thread.id, scheduleCall(args))
          }

          const turns = yield* f.transcript(thread.id, settled(calls.length))
          yield* subscriptionsWhen(f, thread.id, 0)

          return turns.map((turn) => calledBy(turn))
        })

      const unparsed = yield* refused([
        { note: "Check", when: { every: "4 minutes" } },
        { note: "Check", when: { cron: "61 9 * * *" } },
        { note: "Check", when: { cron: "0 0 9 * * *" } },
      ])

      const tooOften = yield* refused([
        { note: "Check", when: { cron: "*/4 * * * *" } },
        { note: "Check", when: { cron: "0,57 * * * *" } },
        { note: "Check", when: { in: "20 minutes", every: "1 hour" } },
      ])

      const neverDue = yield* refused([
        { note: "Check", when: { cron: "0 9 31 2 *" } },
        { note: "Check", when: { every: "Infinity" } },
        { note: "Check", when: { in: "1000000000 days" } },
      ])

      assert.deepStrictEqual(
        [...unparsed, ...tooOften, ...neverDue].map(({ status }) => status),
        Array.from({ length: 9 }, () => "failed" as const),
      )
      assert.include(unparsed[0]!.text, "at least 5 minutes")
      assert.include(unparsed[1]!.text, "isn't a cron line")
      assert.include(unparsed[2]!.text, "five fields")

      for (const { text } of tooOften.slice(0, 2)) assert.include(text, "less than 5 minutes after")
      assert.include(neverDue[0]!.text, "never comes due")

      for (const { text } of neverDue.slice(1)) assert.include(text, "too long")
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
        f.client.WatchSchedules().pipe(
          Stream.filter((schedules) => schedules.length === count),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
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

      const globalSchedule = (yield* f.client.WatchSchedules().pipe(Stream.runHead))
        .pipe(Option.getOrThrow)
        .find(({ subscriber }) => Predicate.isTagged(subscriber, "GlobalChat"))!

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
