import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, PlatformError } from "effect"
import { SqlClient } from "effect/sql"
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { eventually } from "../test/eventually"
import { isolatedHome } from "../test/harness"
import { testConfig } from "../test/testConfig"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { DatabaseLive } from "./Database"
import { folderRemover } from "./removedFolders"

const folders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "glass-removed-" })
  const worktree = join(root, "worktree")
  mkdirSync(join(worktree, "src"), { recursive: true })
  writeFileSync(join(worktree, "src", "file.txt"), "")

  return { root, worktree }
})

const services = (fileSystem: Layer.Layer<FileSystem.FileSystem> = NodeServices.layer) =>
  Layer.unwrap(
    Effect.map(isolatedHome, (home) =>
      DatabaseLive.pipe(
        Layer.provide(testConfig({ GLASS_TOKEN: "unused", GLASS_HOME: home })),
        Layer.provideMerge(fileSystem),
      ),
    ),
  )

const savedPaths = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const saved = yield* sql<{ path: string }>`SELECT path FROM removed_folder`

  return saved.map(({ path }) => path)
})

const allDeleted = eventually(Effect.map(savedPaths, (paths) => assert.deepStrictEqual(paths, [])))

it.live("deletes a removed folder without following its links", () =>
  Effect.gen(function* () {
    const { root, worktree } = yield* folders
    const outside = join(root, "outside")
    mkdirSync(join(outside, "nested"), { recursive: true })
    writeFileSync(join(outside, "kept.txt"), "")
    writeFileSync(join(outside, "nested", "kept.txt"), "")
    symlinkSync(outside, join(worktree, "link"), "junction")

    const linked = join(root, "linked")
    symlinkSync(outside, linked, "junction")

    const remove = yield* folderRemover
    yield* remove(worktree)
    yield* remove(linked)

    assert.isFalse(existsSync(worktree))
    yield* allDeleted
    assert.deepStrictEqual(readdirSync(root), ["outside"])
    assert.sameMembers(readdirSync(outside, { recursive: true, encoding: "utf8" }), [
      "kept.txt",
      "nested",
      join("nested", "kept.txt"),
    ])

    yield* remove(worktree)
  }).pipe(Effect.provide(services())),
)

const refusal = (reason: "NotFound" | "PermissionDenied", method: string) =>
  Effect.fail(
    PlatformError.systemError({
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- systemError requires a reason tag option.
      _tag: reason,
      module: "FileSystem",
      method,
    }),
  )

it.live("deletes nothing while the drive isn't there, and finishes at a later launch", () => {
  let connected = false

  const drive = wrappedFileSystem((fs) => ({
    access: (path) =>
      Effect.suspend(() => (connected ? fs.access(path) : refusal("NotFound", "access"))),
  }))

  return Effect.gen(function* () {
    const { root, worktree } = yield* folders
    const sql = yield* SqlClient.SqlClient
    const left = join(root, "left.removed")
    mkdirSync(join(left, "node_modules"), { recursive: true })
    yield* sql`INSERT INTO removed_folder (path) VALUES (${left})`

    const remove = yield* folderRemover
    yield* remove(worktree).pipe(Effect.flip)

    assert.sameMembers(readdirSync(root), ["left.removed", "worktree"])
    assert.deepStrictEqual(yield* savedPaths, [left])

    connected = true
    yield* folderRemover

    yield* allDeleted
    assert.deepStrictEqual(readdirSync(root), ["worktree"])
  }).pipe(Effect.provide(services(drive)))
})

const refusingMoves = (times: number, moved: string[] = []) => {
  let tries = 0

  return wrappedFileSystem((fs) => ({
    rename: (from, to) =>
      Effect.suspend(() =>
        ++tries > times
          ? fs.rename(from, to).pipe(Effect.tap(() => Effect.sync(() => moved.push(from))))
          : refusal("PermissionDenied", "rename"),
      ),
  }))
}

it.live("moves a folder once the program using it lets go", () => {
  const moved: string[] = []

  return Effect.gen(function* () {
    const { worktree } = yield* folders
    const remove = yield* folderRemover

    yield* remove(worktree)

    assert.deepStrictEqual(moved, [worktree])
  }).pipe(Effect.provide(services(refusingMoves(1, moved))))
})

it.live("deletes a folder in place when it can't be moved", () =>
  Effect.gen(function* () {
    const { worktree } = yield* folders
    const remove = yield* folderRemover

    yield* remove(worktree)

    assert.isFalse(existsSync(worktree))
  }).pipe(Effect.provide(services(refusingMoves(Infinity)))),
)
