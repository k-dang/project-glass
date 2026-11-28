import {
  isRepeating,
  isSchedule,
  type RepeatingSchedule,
  type ScheduleSubject,
  type SubscriptionSubject,
} from "@glass/contracts"
import { Cron, DateTime, Duration, Effect, Match, Option, Predicate, Ref, Result } from "effect"
import { EventLog } from "./EventLog"

export const SHORTEST_GAP = Duration.minutes(5)

export const LATE_AFTER = Duration.minutes(1)

export const SKIPPED_AFTER = Duration.minutes(10)

export const parseCron = (line: string) => Cron.parse(line, DateTime.zoneMakeLocal())

const cronOf = (line: string) => Result.getOrThrow(parseCron(line))

export const firstDueAfter = (when: RepeatingSchedule, after: DateTime.Utc): DateTime.Utc =>
  Match.valueTags(when, {
    Every: ({ interval }) => DateTime.addDuration(after, interval),
    Cron: ({ line }) => DateTime.makeUnsafe(Cron.next(cronOf(line), after)),
  })

export const latestDueBy = (
  when: RepeatingSchedule,
  dueAfter: DateTime.Utc,
  now: DateTime.Utc,
): Option.Option<DateTime.Utc> => {
  const latest = Match.valueTags(when, {
    Every: ({ interval }) => {
      const passed = Math.floor(
        Duration.toMillis(DateTime.distance(dueAfter, now)) / Duration.toMillis(interval),
      )

      return DateTime.addDuration(dueAfter, Duration.times(interval, passed))
    },
    Cron: ({ line }) =>
      DateTime.makeUnsafe(
        Cron.prev(cronOf(line), Math.floor(DateTime.toEpochMillis(now) / 1000) * 1000 + 1000),
      ),
  })

  return DateTime.isGreaterThan(latest, dueAfter) ? Option.some(latest) : Option.none()
}

export const nextDue = ({ when }: ScheduleSubject, dueAfter: DateTime.Utc): DateTime.Utc =>
  isRepeating(when) ? firstDueAfter(when, dueAfter) : when.at

const allOf = (values: ReadonlySet<number>, count: number) =>
  values.size === 0 ? Array.from({ length: count }, (_, value) => value) : [...values]

export const cronComesTooSoon = (cron: Cron.Cron) => {
  const minutes = allOf(cron.minutes, 60).toSorted((a, b) => a - b)
  const hours = new Set(allOf(cron.hours, 24))
  const gaps = minutes.slice(1).map((minute, index) => minute - minutes[index]!)
  const hourAfterHour = [...hours].some((hour) => hours.has((hour + 1) % 24))
  const shortest = Duration.toMinutes(SHORTEST_GAP)

  return (
    gaps.some((gap) => gap < shortest) ||
    (hourAfterHour && 60 - minutes.at(-1)! + minutes[0]! < shortest)
  )
}

export interface Scheduled {
  readonly id: string
  readonly subject: SubscriptionSubject
  readonly subjectKey: string
  readonly createdAt: DateTime.Utc
}

const lastDueOf = (eventLog: EventLog["Service"], subjectKey: string) =>
  eventLog.list({ limit: 1, about: { source: "clock", subjects: [subjectKey] } }).pipe(
    Effect.map(({ events }) =>
      Option.fromUndefinedOr(events[0]?.event).pipe(
        Option.flatMap((event) =>
          Predicate.isTagged(event, "ScheduleDue") ? Option.some(event.dueAt) : Option.none(),
        ),
      ),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("Couldn't read when a Schedule last came due", cause).pipe(
        Effect.as(Option.none<DateTime.Utc>()),
      ),
    ),
  )

export const dueAfterTimes = Effect.fnUntraced(function* (existing: ReadonlyArray<Scheduled>) {
  const eventLog = yield* EventLog
  const startedAt = yield* DateTime.now

  const seeded = yield* Effect.forEach(existing, ({ id, subject, subjectKey, createdAt }) =>
    !isSchedule(subject)
      ? Effect.succeed([])
      : Match.valueTags(subject.when, {
          Once: () => Effect.succeed([]),
          Every: () => Effect.succeed([[id, DateTime.max(createdAt, startedAt)] as const]),
          Cron: () =>
            lastDueOf(eventLog, subjectKey).pipe(
              Effect.map((lastDue) => Option.toArray(lastDue).map((at) => [id, at] as const)),
            ),
        }),
  )

  const moved = yield* Ref.make<ReadonlyMap<string, DateTime.Utc>>(new Map(seeded.flat()))

  return {
    dueAfterOf: Ref.get(moved).pipe(
      Effect.map(
        (dueAfter) =>
          ({ id, createdAt }: Pick<Scheduled, "id" | "createdAt">) =>
            dueAfter.get(id) ?? createdAt,
      ),
    ),
    moveDueAfter: (subscriptionIds: ReadonlyArray<string>, at: DateTime.Utc) =>
      Ref.update(
        moved,
        (dueAfter) => new Map([...dueAfter, ...subscriptionIds.map((id) => [id, at] as const)]),
      ),
  }
})
