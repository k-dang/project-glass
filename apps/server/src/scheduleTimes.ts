import type { RepeatingSchedule, ScheduleSubject } from "@glass/contracts"
import { Cron, DateTime, Duration, Match, Option, Result } from "effect"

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
  countsFrom: DateTime.Utc,
  now: DateTime.Utc,
): Option.Option<DateTime.Utc> => {
  const latest = Match.valueTags(when, {
    Every: ({ interval }) => {
      const passed = Math.floor(
        Duration.toMillis(DateTime.distance(countsFrom, now)) / Duration.toMillis(interval),
      )

      return DateTime.addDuration(countsFrom, Duration.times(interval, passed))
    },
    Cron: ({ line }) =>
      DateTime.makeUnsafe(
        Cron.prev(cronOf(line), Math.floor(DateTime.toEpochMillis(now) / 1000) * 1000 + 1000),
      ),
  })

  return DateTime.isGreaterThan(latest, countsFrom) ? Option.some(latest) : Option.none()
}

export const nextDue = ({ when }: ScheduleSubject, countsFrom: DateTime.Utc): DateTime.Utc =>
  Match.valueTags(when, {
    Once: ({ at }) => at,
    Every: (every) => firstDueAfter(every, countsFrom),
    Cron: (cron) => firstDueAfter(cron, countsFrom),
  })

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
