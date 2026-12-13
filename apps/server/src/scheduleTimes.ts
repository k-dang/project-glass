import { isRepeating, type RepeatingSchedule, type ScheduleSubject } from "@glass/contracts"
import { Array as Arr, Cron, DateTime, Duration, Match, Option, Result } from "effect"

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
  const gaps = Arr.zipWith(minutes.slice(1), minutes, (later, earlier) => later - earlier)
  const hourAfterHour = [...hours].some((hour) => hours.has((hour + 1) % 24))
  const shortest = Duration.toMinutes(SHORTEST_GAP)

  return (
    gaps.some((gap) => gap < shortest) ||
    (hourAfterHour && 60 - Math.max(...minutes) + Math.min(...minutes) < shortest)
  )
}
