import { isRepeating, ScheduleDueEvent } from "@glass/contracts"
import { Clock, Data, DateTime, Duration, Effect, Layer, Option, Stream } from "effect"
import { checksWaitResult } from "./checksWait"
import { withUnit } from "./wideEvents"
import { EventLog, type NewEvent } from "./EventLog"
import { firstDueAfter, LATE_AFTER, latestDueBy, SKIPPED_AFTER } from "./scheduleTimes"
import {
  type DueAfterMove,
  isScheduleState,
  type ScheduleState,
  Subscriptions,
} from "./Subscriptions"
import { cursorsOf } from "./updateDelivery"
import { warn } from "./diagnosticLog"

const LONGEST_WAIT = Duration.minutes(1)

const waitUntil = (wakeAt: DateTime.Utc) =>
  Clock.clockWith((clock) =>
    clock.sleep(
      Duration.millis(
        Math.max(0, DateTime.toEpochMillis(wakeAt) - clock.currentTimeMillisUnsafe()),
      ),
    ),
  )

type Check = Data.TaggedEnum<{
  Due: { readonly event: NewEvent }
  Skipped: { readonly move: DueAfterMove; readonly next: DateTime.Utc }
  Waiting: { readonly next: DateTime.Utc }
}>

const { Due, Skipped, Waiting, $is, $match } = Data.taggedEnum<Check>()

const cameDue = ({ subjectKey }: ScheduleState, dueAt: DateTime.Utc, now: DateTime.Utc) =>
  Due({
    event: {
      event: ScheduleDueEvent.make({
        dueAt,
        late: Duration.isGreaterThan(DateTime.distance(dueAt, now), LATE_AFTER),
      }),
      subject: subjectKey,
      once: `${subjectKey}@${DateTime.formatIso(dueAt)}`,
    },
  })

const checkSchedule = (state: ScheduleState, now: DateTime.Utc): Check => {
  const { when } = state.subject

  if (!isRepeating(when))
    return DateTime.isLessThanOrEqualTo(when.at, now)
      ? cameDue(state, when.at, now)
      : Waiting({ next: when.at })

  const latest = latestDueBy(when, state.dueAfter, now)

  if (Option.isNone(latest)) return Waiting({ next: firstDueAfter(when, state.dueAfter) })

  return Duration.isGreaterThan(DateTime.distance(latest.value, now), SKIPPED_AFTER)
    ? Skipped({
        move: { subscriptionId: state.id, at: latest.value },
        next: firstDueAfter(when, latest.value),
      })
    : cameDue(state, latest.value, now)
}

export const ClockSource = Layer.effectDiscard(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions
    const eventLog = yield* EventLog

    const report = Effect.fnUntraced(
      function* (now: DateTime.Utc) {
        const states = yield* subscriptions.about("clock")

        const { waits } = yield* subscriptions.githubCoverage

        if (states.length === 0 && waits.length === 0) return Option.none()

        yield* eventLog.record(
          "github",
          waits.flatMap((wait) => checksWaitResult(wait, now)),
        )

        const waiting = new Set(
          (yield* eventLog.after(cursorsOf(states))).map(({ subject }) => subject),
        )

        const checks = states
          .filter(isScheduleState)
          .filter(({ subjectKey }) => !waiting.has(subjectKey))
          .map((state) => checkSchedule(state, now))

        yield* eventLog.record(
          "clock",
          checks.filter($is("Due")).map(({ event }) => event),
        )

        yield* subscriptions.moveDueAfter(checks.filter($is("Skipped")).map(({ move }) => move))

        return Option.some(
          [
            ...waits.flatMap(({ deadline }) =>
              DateTime.isGreaterThan(deadline, now) ? [deadline] : [],
            ),
            ...checks.flatMap(
              $match({
                Due: () => [],
                Skipped: ({ next }) => [next],
                Waiting: ({ next }) => [next],
              }),
            ),
          ].reduce(
            (soonest, at) => DateTime.min(soonest, at),
            DateTime.addDuration(now, LONGEST_WAIT),
          ),
        )
      },
      Effect.catch((cause) =>
        warn("Couldn't report the Schedules that came due", cause).pipe(
          Effect.andThen(DateTime.now),
          Effect.map((now) => Option.some(DateTime.addDuration(now, LONGEST_WAIT))),
        ),
      ),
    )

    const checkWhileScheduled = Effect.gen(function* () {
      const checkAgainAt = yield* DateTime.now.pipe(
        Effect.flatMap(report),
        Effect.uninterruptible,
        withUnit("ClockSource.report"),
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
