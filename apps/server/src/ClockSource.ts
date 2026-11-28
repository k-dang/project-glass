import { isRepeating, isSchedule, ScheduleDueEvent, type ScheduleSubject } from "@glass/contracts"
import { Clock, DateTime, Duration, Effect, Layer, Option } from "effect"
import { EventLog, type NewEvent } from "./EventLog"
import { firstDueAfter, LATE_AFTER, latestDueBy, SKIPPED_AFTER } from "./scheduleTimes"
import { Subscriptions, type SubscriptionState } from "./Subscriptions"

const LONGEST_WAIT = Duration.minutes(1)

const waitUntil = (wakeAt: DateTime.Utc) =>
  Clock.clockWith((clock) =>
    clock.sleep(
      Duration.millis(
        Math.max(0, DateTime.toEpochMillis(wakeAt) - clock.currentTimeMillisUnsafe()),
      ),
    ),
  )

const cameDue = (id: string, dueAt: DateTime.Utc, now: DateTime.Utc): NewEvent => ({
  event: ScheduleDueEvent.make({
    dueAt,
    late: Duration.isGreaterThan(DateTime.distance(dueAt, now), LATE_AFTER),
  }),
  subject: id,
  once: `${id}@${DateTime.formatIso(dueAt)}`,
})

interface ScheduleCheck {
  readonly due: ReadonlyArray<NewEvent>
  readonly skipped: ReadonlyArray<{ readonly subscriptionId: string; readonly at: DateTime.Utc }>
  readonly upcoming: ReadonlyArray<DateTime.Utc>
}

const checkSchedule = (
  { id: subscriptionId, dueAfter }: SubscriptionState,
  { id, when }: ScheduleSubject,
  now: DateTime.Utc,
): ScheduleCheck => {
  if (!isRepeating(when))
    return DateTime.isLessThanOrEqualTo(when.at, now)
      ? { due: [cameDue(id, when.at, now)], skipped: [], upcoming: [] }
      : { due: [], skipped: [], upcoming: [when.at] }

  const latest = latestDueBy(when, dueAfter, now)

  if (Option.isNone(latest))
    return { due: [], skipped: [], upcoming: [firstDueAfter(when, dueAfter)] }

  return Duration.isGreaterThan(DateTime.distance(latest.value, now), SKIPPED_AFTER)
    ? {
        due: [],
        skipped: [{ subscriptionId, at: latest.value }],
        upcoming: [firstDueAfter(when, latest.value)],
      }
    : { due: [cameDue(id, latest.value, now)], skipped: [], upcoming: [] }
}

export const ClockSource = Layer.effectDiscard(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions
    const eventLog = yield* EventLog

    const report = Effect.fnUntraced(
      function* (now: DateTime.Utc) {
        const states = yield* subscriptions.about("clock")

        const waiting = new Set(
          (yield* eventLog.after(
            states.map(({ source, subjectKey, deliveredThrough }) => ({
              source,
              subject: subjectKey,
              after: deliveredThrough,
            })),
          )).map(({ subject }) => subject),
        )

        const checks = states.flatMap((state) =>
          isSchedule(state.subject) && !waiting.has(state.subjectKey)
            ? [checkSchedule(state, state.subject, now)]
            : [],
        )

        yield* eventLog.record(
          "clock",
          checks.flatMap(({ due }) => due),
        )

        yield* Effect.forEach(
          checks.flatMap(({ skipped }) => skipped),
          ({ subscriptionId, at }) => subscriptions.moveDueAfter(subscriptionId, at),
          { discard: true },
        )

        return checks.flatMap(({ upcoming }) => upcoming)
      },
      Effect.catch((cause) =>
        Effect.logWarning("Couldn't report the Schedules that came due", cause).pipe(
          Effect.as<ReadonlyArray<DateTime.Utc>>([]),
        ),
      ),
    )

    yield* Effect.gen(function* () {
      const now = yield* DateTime.now

      const upcoming = yield* report(now).pipe(
        Effect.withSpan("ClockSource.report", { root: true }),
      )

      yield* waitUntil(
        upcoming.reduce(
          (soonest, at) => DateTime.min(soonest, at),
          DateTime.addDuration(now, LONGEST_WAIT),
        ),
      )
    }).pipe(Effect.forever, Effect.forkScoped)
  }),
)
