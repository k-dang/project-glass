import { assert, it } from "@effect/vitest"
import { Duration, Effect } from "effect"
import { inboxWaitsOf } from "./inboxWaits"

it.effect("cancels a request still preparing when the Inbox closes", () =>
  Effect.gen(function* () {
    const waits = yield* inboxWaitsOf<string, string>({
      idOf: (id) => id,
      cancelled: "cancelled",
      timedOut: "timed out",
    })

    yield* waits.close
    const answer = yield* waits.wait("late", "session", Duration.minutes(10), "owner")
    assert.equal(answer, "cancelled")
  }),
)
