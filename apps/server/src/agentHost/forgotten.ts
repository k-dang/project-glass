import { Effect, FileSystem, Redacted, SubscriptionRef } from "effect"
import { recordNamesHost } from "./hostAddress"
import type { Journal } from "./Journal"
import { warn } from "../diagnosticLog"

export const RECORD_CHECK_INTERVAL = "1 minute"

export const forgottenByGlass = (
  record: string,
  token: Redacted.Redacted,
  attendance: Journal["Service"]["attendance"],
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem

    const forgotten = Effect.gen(function* () {
      if (yield* recordNamesHost(fs, record, Redacted.value(token))) return false

      return (yield* SubscriptionRef.get(attendance)).followers === 0
    })

    yield* forgotten.pipe(
      Effect.delay(RECORD_CHECK_INTERVAL),
      Effect.repeat({ until: (gone) => gone }),
    )

    yield* warn("Glass no longer records this agent host, so it stops")
  })
