import { Effect, FileSystem, Layer } from "effect"
import { Checkouts } from "../src/Checkouts"

export const emptyCheckouts = Layer.effect(
  Checkouts,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem

    return Checkouts.of({
      checkout: () => fs.makeTempDirectoryScoped({ prefix: "glass-checkout-" }).pipe(Effect.orDie),
      checkoutInto: (_, __, folder) =>
        fs.makeDirectory(folder, { recursive: true }).pipe(Effect.orDie),
    })
  }),
)
