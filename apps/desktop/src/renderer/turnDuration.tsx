import type { TurnEnd } from "@glass/contracts"
import { DateTime } from "effect"

export const elapsed = (sentAt: DateTime.Utc, ended: Pick<TurnEnd, "at">) => {
  const seconds = Math.round(
    (DateTime.toEpochMillis(ended.at) - DateTime.toEpochMillis(sentAt)) / 1000,
  )

  return (
    <time dateTime={`PT${seconds}S`}>
      {seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}
    </time>
  )
}
