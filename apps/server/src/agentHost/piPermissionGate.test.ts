import { NodeServices } from "@effect/platform-node"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { symlinkSync } from "node:fs"
import { join } from "node:path"
import { rulingOn } from "./piPermissionGate"

it.effect("accepts edits only where pi would really write inside the Thread's folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped()
    const folder = join(home, "work")
    yield* fs.makeDirectory(folder)
    symlinkSync(home, join(folder, "linked"), "junction")
    symlinkSync(join(home, "missing"), join(folder, "dangling"), "junction")

    const rulings = yield* Effect.forEach(
      [
        "new/deep/file.txt",
        join(folder, "file.txt"),
        "../file.txt",
        "~/file.txt",
        "@../file.txt",
        "file:///file.txt",
        "linked/file.txt",
        "dangling/file.txt",
        "no-break\u00a0space.txt",
      ],
      (path) =>
        rulingOn(
          JSON.stringify({ toolName: "write", source: "builtin:write", input: { path } }),
          "acceptEdits",
          folder,
        ).pipe(Effect.map(({ _tag }) => [path, _tag === "Ask"])),
    )

    assert.deepStrictEqual(rulings, [
      ["new/deep/file.txt", false],
      [join(folder, "file.txt"), false],
      ["../file.txt", true],
      ["~/file.txt", true],
      ["@../file.txt", true],
      ["file:///file.txt", true],
      ["linked/file.txt", true],
      ["dangling/file.txt", true],
      ["no-break\u00a0space.txt", true],
    ])
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
