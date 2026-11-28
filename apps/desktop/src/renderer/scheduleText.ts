import type { Subscription } from "@glass/contracts"
import { DateTime } from "effect"
import { firstLine } from "./firstLine"

const dueText = (at: DateTime.Utc) =>
  `Due ${DateTime.toDate(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`

export const scheduleText = ({ note, nextDue }: Subscription) => {
  const label = firstLine(note)

  return {
    label,
    endLabel: `End the Schedule ${label}`,
    due: nextDue === undefined ? [] : [dueText(nextDue)],
  }
}
