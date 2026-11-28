import type { ScheduleSubject } from "@glass/contracts"
import { DateTime, Duration, Match } from "effect"
import { firstLine } from "./firstLine"
import { shortDate } from "./shortDate"

const repeatsText = ({ when }: ScheduleSubject) =>
  Match.valueTags(when, {
    Once: () => [],
    Every: ({ interval }) => [`Every ${Duration.format(interval)}`],
    Cron: ({ line }) => [`Cron ${line}`],
  })

export const scheduleText = (
  schedule: ScheduleSubject,
  note: string,
  nextDue: DateTime.Utc | undefined,
) => {
  const label = firstLine(note)

  return {
    label,
    endLabel: `End the Schedule ${label}`,
    details: [
      ...repeatsText(schedule),
      ...(nextDue === undefined ? [] : [`Due ${shortDate(nextDue)}`]),
    ],
  }
}
