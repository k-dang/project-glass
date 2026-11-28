import { DateTime } from "effect"

export const dueText = (at: DateTime.Utc) =>
  `Due ${DateTime.toDate(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`
