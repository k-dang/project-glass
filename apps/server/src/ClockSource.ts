import { ScheduleDueEvent } from "@glass/contracts"
import { Clock, DateTime, Duration, Effect, Layer, Predicate } from "effect"
import { EventLog, type NewEvent } from "./EventLog"
import { Subscriptions } from "./Subscriptions"

const LONGEST_WAIT = Duration.minutes(1)

const LATE_AFTER = Duration.minutes(1)

const waitUntil = (wakeAt: DateTime.Utc) =>
  Clock.clockWith((clock) =>
    clock.sleep(
      Duration.millis(
        Math.max(0, DateTime.toEpochMillis(wakeAt) - clock.currentTimeMillisUnsafe()),
      ),
    ),
  )

export const ClockSource = Layer.effectDiscard(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions
    const eventLog = yield* EventLog

    const report = Effect.fnUntraced(
      function* (now: DateTime.Utc) {
        const schedules = (yield* subscriptions.about("clock")).flatMap(({ subject }) =>
          Predicate.isTagged(subject, "Schedule") ? [subject] : [],
        )

        yield* eventLog.record(
          "clock",
          schedules.flatMap(({ id, when: { at } }): ReadonlyArray<NewEvent> =>
            DateTime.isLessThanOrEqualTo(at, now)
              ? [
                  {
                    event: ScheduleDueEvent.make({
                      dueAt: at,
                      late: Duration.isGreaterThan(DateTime.distance(at, now), LATE_AFTER),
                    }),
                    subject: id,
                    once: `${id}@${DateTime.formatIso(at)}`,
                  },
                ]
              : [],
          ),
        )

        return schedules
          .map(({ when: { at } }) => at)
          .filter((at) => DateTime.isGreaterThan(at, now))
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
