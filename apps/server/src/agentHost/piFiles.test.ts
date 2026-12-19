import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isolatedHome } from "../../test/harness"
import { removeUnusedFiles, storedFile } from "./piFiles"

it.live("stores each contents once, at a path every host shares", () =>
  Effect.gen(function* () {
    const folder = join(yield* isolatedHome, "pi")
    const contents = "export default () => {}\n".repeat(50_000)

    const paths = yield* Effect.all(
      Array.from({ length: 8 }, () => storedFile(folder, "tools.js", contents)),
      { concurrency: "unbounded" },
    )

    const other = yield* storedFile(folder, "tools.js", "export default () => null\n")

    assert.lengthOf(new Set(paths), 1)
    assert.strictEqual(readFileSync(paths[0]!, "utf8"), contents)
    assert.notStrictEqual(other, paths[0])
    assert.sameMembers(
      readdirSync(folder),
      [paths[0]!, other].map((path) => path.slice(folder.length + 1)),
    )
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)

it.live("reuses a file after a failed rename only when its bytes match", () =>
  Effect.gen(function* () {
    const folder = join(yield* isolatedHome, "pi")
    const store = storedFile(folder, "tools.js", "export default 1")
    const path = yield* store
    const fs = yield* FileSystem.FileSystem
    const failed = yield* Effect.flip(fs.rename(join(folder, "missing"), path))

    const locked = store.pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        rename: () => Effect.fail(failed),
      }),
    )

    assert.strictEqual(yield* locked, path)
    writeFileSync(path, "export default 2")
    assert.strictEqual(yield* Effect.flip(locked), failed)
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)

it.live("removes files unused for a week, and keeps one stored again", () =>
  Effect.gen(function* () {
    const folder = join(yield* isolatedHome, "pi")
    const unused = yield* storedFile(folder, "instructions.md", "old")
    const used = yield* storedFile(folder, "instructions.md", "new")
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    utimesSync(unused, eightDaysAgo, eightDaysAgo)
    utimesSync(used, eightDaysAgo, eightDaysAgo)
    yield* storedFile(folder, "instructions.md", "new")

    yield* removeUnusedFiles(folder)

    assert.isFalse(existsSync(unused))
    assert.isTrue(existsSync(used))
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)
