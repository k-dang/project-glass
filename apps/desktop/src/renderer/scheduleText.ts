import { isSchedule, type Subscription } from "@glass/contracts"
import { Duration, Match } from "effect"
import { firstLine } from "./firstLine"
import { shortDate } from "./shortDate"

const repeatsText = ({ subject }: Subscription) =>
  isSchedule(subject)
    ? Match.valueTags(subject.when, {
        Once: () => [],
        Every: ({ interval }) => [`Every ${Duration.format(interval)}`],
        Cron: ({ line }) => [`Cron ${line}`],
      })
    : []

export const scheduleText = (subscription: Subscription) => {
  const label = firstLine(subscription.note)
  const { nextDue } = subscription

  return {
    label,
    endLabel: `End the Schedule ${label}`,
    details: [
      ...repeatsText(subscription),
      ...(nextDue === undefined ? [] : [`Due ${shortDate(nextDue)}`]),
    ],
  }
}
