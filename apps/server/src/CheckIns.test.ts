import { assert, it } from "@effect/vitest"
import { ChangedFile, TextPatch } from "@glass/contracts"
import { Duration, Effect, Layer } from "effect"
import { resolve } from "node:path"
import { Changes } from "./Changes"
import { CheckIns } from "./CheckIns"
import { FeedbackNotes } from "./FeedbackNotes"
import { Git } from "./git"

const folder = resolve("project")

const file = new ChangedFile({
  path: "retry.ts",
  previousPath: null,
  changeType: "added",
  additions: 1,
  deletions: 0,
  patch: TextPatch.make({ hunks: "@@ -0,0 +1 @@\n+export const attempts = 3" }),
})

it.effect("refuses a second Check-in on a folder that already has one waiting", () =>
  Effect.gen(function* () {
    const checkIns = yield* CheckIns

    const ask = (session: string) =>
      checkIns.ask({
        folder,
        baseRef: "main",
        session,
        asyncOwner: session,
        askedBy: session,
        summary: null,
        timeout: Duration.hours(1),
      })

    assert.equal((yield* ask("first"))._tag, "Pending")
    const refused = yield* Effect.flip(ask("second"))

    assert.equal(refused.message, `A Check-in on ${folder} is already waiting in the Inbox.`)
  }).pipe(
    Effect.provide(CheckIns.layer),
    Effect.provide(Layer.mock(Git)({ run: () => Effect.succeed(folder) })),
    Effect.provide(Layer.mock(Changes)({ since: () => Effect.succeed([file]) })),
    Effect.provide(Layer.mock(FeedbackNotes)({})),
  ),
)
