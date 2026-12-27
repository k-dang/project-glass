import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, PlatformError } from "effect"
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { eventually } from "../test/eventually"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { folderRemover } from "./removedFolders"

const folders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "glass-removed-" })
  const removed = join(root, "removed")
  const worktree = join(root, "worktree")
  mkdirSync(join(worktree, "src"), { recursive: true })
  writeFileSync(join(worktree, "src", "file.txt"), "")

  return { root, removed, worktree }
})

const emptied = (directory: string) =>
  eventually(Effect.sync(() => assert.deepStrictEqual(readdirSync(directory), [])))

it.live("deletes a removed folder without following its links", () =>
  Effect.gen(function* () {
    const { root, removed, worktree } = yield* folders
    const outside = join(root, "outside")
    mkdirSync(join(outside, "nested"), { recursive: true })
    writeFileSync(join(outside, "kept.txt"), "")
    writeFileSync(join(outside, "nested", "kept.txt"), "")
    symlinkSync(outside, join(worktree, "link"), "junction")

    const linked = join(root, "linked")
    symlinkSync(outside, linked, "junction")

    const remove = yield* folderRemover([removed])
    yield* remove(worktree, removed, "thread")
    yield* remove(linked, removed, "linked")

    assert.isFalse(existsSync(worktree))
    yield* emptied(removed)
    assert.sameMembers(readdirSync(outside, { recursive: true, encoding: "utf8" }), [
      "kept.txt",
      "nested",
      join("nested", "kept.txt"),
    ])

    yield* remove(worktree, removed, "thread")
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.live("deletes at launch what an earlier run left", () =>
  Effect.gen(function* () {
    const { root, removed } = yield* folders
    const elsewhere = join(root, "elsewhere")
    mkdirSync(join(removed, "thread", "node_modules"), { recursive: true })
    mkdirSync(join(elsewhere, "thread", "node_modules"), { recursive: true })

    yield* folderRemover([removed, join(root, "missing"), elsewhere])

    yield* emptied(removed)
    yield* emptied(elsewhere)
  }).pipe(Effect.provide(NodeServices.layer)),
)

const refusingMoves = (times: number, moved: string[] = []) => {
  let tries = 0

  return wrappedFileSystem((fs) => ({
    rename: (from, to) =>
      Effect.suspend(() =>
        ++tries > times
          ? fs.rename(from, to).pipe(Effect.tap(() => Effect.sync(() => moved.push(from))))
          : Effect.fail(
              PlatformError.systemError({
                // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- systemError requires a reason tag option.
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "rename",
              }),
            ),
      ),
  }))
}

it.live("moves a folder once the program using it lets go", () => {
  const moved: string[] = []

  return Effect.gen(function* () {
    const { removed, worktree } = yield* folders
    const remove = yield* folderRemover([removed])

    yield* remove(worktree, removed, "thread")

    assert.deepStrictEqual(moved, [worktree])
  }).pipe(Effect.provide(refusingMoves(1, moved)))
})

it.live("deletes a folder in place when it can't be moved", () =>
  Effect.gen(function* () {
    const { removed, worktree } = yield* folders
    const remove = yield* folderRemover([removed])

    yield* remove(worktree, removed, "thread")

    assert.isFalse(existsSync(worktree))
  }).pipe(Effect.provide(refusingMoves(Infinity))),
)
