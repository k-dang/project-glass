import { PullRequestRef, referenceKey, type Revision, StaleRevision } from "@glass/contracts"
import { Effect, FileSystem, Layer } from "effect"
import { dirname } from "node:path"
import { pathInside } from "../src/agentHost/sentSkills"
import { Checkouts } from "../src/Checkouts"
import type { FakePullRequest } from "./fakePullRequest"

export const scriptedCheckouts = (pr?: FakePullRequest) =>
  Layer.effect(
    Checkouts,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem

      const checkoutInto = Effect.fnUntraced(function* (
        ref: PullRequestRef,
        revision: Revision,
        folder: string,
      ) {
        const seeded =
          pr && referenceKey(ref) === referenceKey(new PullRequestRef(pr)) ? pr : undefined

        if (seeded && (revision.base !== seeded.base.sha || revision.head !== seeded.head.sha))
          return yield* new StaleRevision()

        yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.orDie)

        for (const [path, content] of Object.entries(seeded?.head.files ?? {})) {
          const file = pathInside(folder, path)

          if (file === null) throw new Error("Invalid scripted checkout path: " + path)

          yield* fs.makeDirectory(dirname(file), { recursive: true }).pipe(Effect.orDie)
          yield* fs.writeFileString(file, content).pipe(Effect.orDie)
        }
      })

      return Checkouts.of({
        checkout: (ref, revision) =>
          fs.makeTempDirectoryScoped({ prefix: "glass-checkout-" }).pipe(
            Effect.orDie,
            Effect.tap((folder) => checkoutInto(ref, revision, folder)),
          ),
        checkoutInto,
      })
    }),
  )

export const emptyCheckouts = scriptedCheckouts()
