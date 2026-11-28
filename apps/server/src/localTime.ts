import { DateTime } from "effect"

export const localTime = (at: DateTime.Utc) =>
  DateTime.formatIsoOffset(DateTime.makeZonedUnsafe(at, { timeZone: DateTime.zoneMakeLocal() }))
