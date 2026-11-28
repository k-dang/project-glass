import { isRepeating, isSchedule, ScheduleDueEvent, type ScheduleSubject } from "@glass/contracts"
import { Clock, DateTime, Duration, Effect, Layer, Option, Stream } from "effect"
import { EventLog, type NewEvent } from "./EventLog"
import { firstDueAfter, LATE_AFTER, latestDueBy, SKIPPED_AFTER } from "./scheduleTimes"
import { Subscriptions, type SubscriptionState } from "./Subscriptions"
import { cursorsOf } from "./updateDelivery"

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

        if (states.length === 0) return Option.none()

        const waiting = new Set(
          (yield* eventLog.after(cursorsOf(states))).map(({ subject }) => subject),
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

        return Option.some(
          checks
            .flatMap(({ upcoming }) => upcoming)
            .reduce(
              (soonest, at) => DateTime.min(soonest, at),
              DateTime.addDuration(now, LONGEST_WAIT),
            ),
        )
      },
      Effect.catch((cause) =>
        Effect.logWarning("Couldn't report the Schedules that came due", cause).pipe(
          Effect.andThen(DateTime.now),
          Effect.map((now) => Option.some(DateTime.addDuration(now, LONGEST_WAIT))),
        ),
      ),
    )

    const checkWhileScheduled = Effect.gen(function* () {
      const checkAgainAt = yield* DateTime.now.pipe(
        Effect.flatMap(report),
        Effect.withSpan("ClockSource.report", { root: true }),
      )

      yield* Option.match(checkAgainAt, { onNone: () => Effect.never, onSome: waitUntil })
    }).pipe(Effect.forever)

    yield* subscriptions.changes.pipe(
      Stream.switchMap(() => Stream.fromEffect(checkWhileScheduled)),
      Stream.runDrain,
      Effect.forkScoped,
    )
  }),
)
