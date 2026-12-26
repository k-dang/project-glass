import { assert, it } from "@effect/vitest"
import {
  ChecksWaitEndedEvent,
  ChecksWaitSubject,
  PullRequestRef,
  ScheduleDueEvent,
} from "@glass/contracts"
import { Clock, Context, DateTime, Duration, Effect, Exit, Layer, Scope, Stream } from "effect"
import type { Tool } from "effect/ai"
import { TestClock } from "effect/testing"
import { vi } from "vite-plus/test"
import {
  callTool,
  databaseWithAThread,
  startUsersTurn,
  subscriptionServices,
} from "../test/subscriptionStore"
import { until } from "../test/until"
import { checksWaitResult } from "./checksWait"
import { ClockSource } from "./ClockSource"
import { EventLog } from "./EventLog"
import { GitHubSource } from "./GitHubSource"
import { SubscriptionToolHandlers, SubscriptionTools } from "./mcp/subscriptionTools"
import { Subscriptions } from "./Subscriptions"
import { deliveredOf, isTelling } from "./updateDelivery"
import { pendingOf } from "./Updates"

type ScheduleInput = Tool.ParametersEncoded<(typeof SubscriptionTools.tools)["schedule"]>

const epoch = (iso: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso))

const due = (iso: string, late: boolean) =>
  ScheduleDueEvent.make({ dueAt: DateTime.makeUnsafe(iso), late })

const services = ClockSource.pipe(
  Layer.provideMerge(SubscriptionToolHandlers),
  Layer.provideMerge(Layer.mock(GitHubSource)({})),
  Layer.provideMerge(subscriptionServices),
)

const schedulesFrom = Effect.fnUntraced(function* (now: string) {
  vi.stubEnv("TZ", "America/Los_Angeles")
  const timers = yield* TestClock.make()
  yield* timers.setTime(epoch(now))
  let slept = 0

  const wallMillis = () => timers.currentTimeMillisUnsafe() + slept

  const clock: Clock.Clock = Object.assign(Object.create(timers), {
    currentTimeMillisUnsafe: wallMillis,
    currentTimeMillis: Effect.sync(wallMillis),
  })

  const onDevice = Effect.provideService(Clock.Clock, clock)
  const database = yield* databaseWithAThread

  const open = Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope)

    const running = yield* Layer.buildWithScope(
      services.pipe(Layer.provide(Layer.succeedContext(database))),
      scope,
    ).pipe(onDevice)

    const subscriptions = Context.get(running, Subscriptions)
    const eventLog = Context.get(running, EventLog)

    const pending = subscriptions.states("thread").pipe(
      Effect.flatMap((states) => pendingOf(eventLog, states, null, false)),
      onDevice,
    )

    return {
      running,
      quit: Scope.close(scope, Exit.void),
      nextDueIs: (iso: string) =>
        until(
          subscriptions.watch("thread"),
          (all) =>
            all.length === 1 &&
            all[0]?.nextDue !== undefined &&
            DateTime.formatIso(all[0].nextDue) === iso,
          `the Schedule to come due next at ${iso}`,
        ),
      told: Effect.gen(function* () {
        const telling = yield* until(
          eventLog.changes.pipe(Stream.mapEffect(() => pending)),
          (all) => all.some(isTelling),
          "a Schedule to come due",
        )

        yield* subscriptions.deliver(deliveredOf(telling))

        return telling
          .filter(isTelling)
          .flatMap(({ standing }) => standing.events.map(({ event }) => event))
      }),
    }
  })

  const first = yield* open
  const turnId = yield* startUsersTurn.pipe(Effect.provide(first.running), onDevice)

  const schedule = Effect.fnUntraced(
    function* (when: ScheduleInput["when"]) {
      const answer = yield* callTool(
        SubscriptionTools,
        { threadId: "thread", turnId },
        "schedule",
        {
          note: "Check",
          when,
        },
      )

      return JSON.stringify(answer)
    },
    Effect.provide(first.running),
    onDevice,
  )

  return {
    ...first,
    turnId,
    onDevice,
    open,
    schedule,
    setTime: (iso: string) => timers.setTime(epoch(iso)),
    pass: timers.adjust,
    sleepDevice: (input: Duration.Input) =>
      Effect.sync(() => {
        slept += Duration.toMillis(Duration.fromInputUnsafe(input))
      }),
  }
})

const NOW = "2026-11-28T17:00:00Z"

const wait = ChecksWaitSubject.make({
  id: "wait",
  pullRequest: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 }),
  head: "a".repeat(40),
  deadline: DateTime.makeUnsafe("2026-11-28T17:05:00Z"),
})

it("the deadline wins an exact tie with passing checks", () => {
  const results = checksWaitResult(wait, wait.deadline, {
    state: "open",
    checks: "passing",
    head: wait.head,
  })

  assert.deepStrictEqual(
    results.map(({ event }) => event),
    [
      ChecksWaitEndedEvent.make({
        pullRequest: wait.pullRequest,
        head: wait.head,
        outcome: "deadline",
        observedHead: null,
      }),
    ],
  )
})

const waiting = Effect.gen(function* () {
  const s = yield* schedulesFrom(NOW)
  const subscriptions = Context.get(s.running, Subscriptions)

  yield* subscriptions.subscribe(
    "thread",
    { threadId: "thread", turnId: s.turnId },
    {
      prepare: Effect.succeed({ subject: wait }),
      kinds: ["ChecksWaitEnded"],
      note: "Report CI",
    },
  )

  return s
})

it.live("an overdue checks wait ends once after restart", () =>
  Effect.gen(function* () {
    const s = yield* waiting
    yield* s.quit
    yield* s.setTime(DateTime.formatIso(wait.deadline))
    const again = yield* s.open
    assert.deepStrictEqual(yield* again.told, [
      ChecksWaitEndedEvent.make({
        pullRequest: wait.pullRequest,
        head: wait.head,
        outcome: "deadline",
        observedHead: null,
      }),
    ])
    assert.isEmpty(yield* Context.get(again.running, Subscriptions).list("thread"))
  }),
)

it.live("a recorded CI result survives log pruning and a restart past the deadline", () =>
  Effect.gen(function* () {
    const s = yield* waiting
    const events = Context.get(s.running, EventLog)
    yield* events
      .record(
        "github",
        checksWaitResult(wait, DateTime.makeUnsafe(NOW), {
          state: "open",
          checks: "passing",
          head: wait.head,
        }),
      )
      .pipe(s.onDevice)
    yield* s.quit
    yield* s.setTime("2027-01-01T00:00:00Z")
    const again = yield* s.open

    assert.deepStrictEqual(yield* again.told, [
      ChecksWaitEndedEvent.make({
        pullRequest: wait.pullRequest,
        head: wait.head,
        outcome: "passed",
        observedHead: wait.head,
      }),
    ])
  }),
)

it.live(
  "a Schedule whose time passed while the device slept comes due once the clock notices, marked late",
  () =>
    Effect.gen(function* () {
      const s = yield* schedulesFrom(NOW)
      const text = yield* s.schedule({ at: "2026-11-28T10:00" })

      yield* s.sleepDevice("269 minutes")
      yield* s.pass("1 minute")

      assert.include(text, "2026-11-28T10:00:00.000-08:00")
      assert.deepStrictEqual(yield* s.told, [due("2026-11-28T18:00:00Z", true)])
    }),
)

it.live(
  "a cron time noticed within ten minutes runs, marked late, and one noticed later is skipped for the next",
  () =>
    Effect.gen(function* () {
      const s = yield* schedulesFrom(NOW)
      yield* s.schedule({ cron: "0 * * * *" })

      yield* s.sleepDevice("64 minutes")
      yield* s.pass("1 minute")
      const late = yield* s.told

      yield* s.sleepDevice("69 minutes")
      yield* s.pass("1 minute")
      yield* s.nextDueIs("2026-11-28T20:00:00.000Z")
      yield* s.pass("45 minutes")

      assert.deepStrictEqual(late, [due("2026-11-28T18:00:00Z", true)])
      assert.deepStrictEqual(yield* s.told, [due("2026-11-28T20:00:00Z", false)])
    }),
)

it.live(
  "after a restart, an every Schedule keeps the next due it had before, and catches up a time it just missed",
  () =>
    Effect.gen(function* () {
      const s = yield* schedulesFrom(NOW)
      yield* s.schedule({ every: "30 minutes" })
      yield* s.quit

      yield* s.setTime("2026-11-28T17:10:00Z")
      const reopened = yield* s.open
      yield* reopened.nextDueIs("2026-11-28T17:30:00.000Z")
      yield* reopened.quit

      yield* s.setTime("2026-11-28T18:05:00Z")
      const again = yield* s.open

      assert.deepStrictEqual(yield* again.told, [due("2026-11-28T18:00:00Z", true)])
    }),
)

it.live("after a restart, a cron Schedule that came due just before lists its next time", () =>
  Effect.gen(function* () {
    const s = yield* schedulesFrom(NOW)
    yield* s.schedule({ cron: "0 * * * *" })
    yield* s.pass("60 minutes")
    yield* s.told
    yield* s.quit

    yield* s.setTime("2026-11-28T18:05:00Z")
    const reopened = yield* s.open
    yield* reopened.nextDueIs("2026-11-28T19:00:00.000Z")
  }),
)

it.live("a cron line stays at its local time across a daylight-saving change", () =>
  Effect.gen(function* () {
    const s = yield* schedulesFrom("2026-10-31T17:00:00Z")
    const text = yield* s.schedule({ cron: "0 9 * * *" })

    yield* s.sleepDevice("1435 minutes")
    yield* s.pass("5 minutes")

    assert.include(text, "2026-11-01T09:00:00.000-08:00")
    assert.deepStrictEqual(yield* s.told, [due("2026-11-01T17:00:00Z", false)])
  }),
)

const refusals: ReadonlyArray<readonly [when: ScheduleInput["when"], because: string]> = [
  [{ every: "4 minutes" }, "at least 5 minutes"],
  [{ cron: "61 9 * * *" }, "isn't a cron line"],
  [{ cron: "0 0 9 * * *" }, "five fields"],
  [{ at: "2026-11-28T08:59" }, "has passed"],
  [{ in: "0 minutes" }, "longer than zero"],
  [{ cron: "*/4 * * * *" }, "less than 5 minutes after"],
  [{ cron: "0,57 * * * *" }, "less than 5 minutes after"],
  [{ cron: "0,3 9 * * *" }, "less than 5 minutes after"],
  [{ cron: "0 9 31 2 *" }, "never comes due"],
  [{ every: "Infinity" }, "too long"],
  [{ in: "1000000000 days" }, "too long"],
]

it.live("refuses a time that can't work, saying why", () =>
  Effect.gen(function* () {
    const s = yield* schedulesFrom(NOW)

    for (const [when, because] of refusals) {
      const refused = yield* s.schedule(when).pipe(Effect.flip)

      assert.include(refused.message, because)
    }

    assert.isEmpty(yield* Context.get(s.running, Subscriptions).list("thread"))
  }),
)
