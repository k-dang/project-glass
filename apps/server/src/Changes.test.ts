import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { BinaryFile, ChangedFile, NoTextChanges, TextPatch } from "@glass/contracts"
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer } from "effect"
import { TestClock } from "effect/testing"
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { copiedFolder, gitIn } from "../test/gitRepositories"
import { Git } from "./git"
import { Changes } from "./Changes"

const ChangesLive = Changes.layer.pipe(
  Layer.provide(Git.layer),
  Layer.provideMerge(NodeServices.layer),
)

const temporaryFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem

  return yield* fs.makeTempDirectoryScoped({ prefix: "glass-changes-" })
})

const copyBranchWithWork = copiedFolder((folder) => {
  const write = (path: string, text: string) => writeFileSync(join(folder, path), text)

  gitIn(folder, "init", "--quiet", "--initial-branch=main")
  write("notes.md", "start\n")
  write("plan.md", "plan\n")
  gitIn(folder, "add", ".")
  gitIn(folder, "commit", "--quiet", "-m", "Start")
  gitIn(folder, "switch", "--quiet", "-c", "work")
  write("notes.md", "committed\n")
  gitIn(folder, "commit", "--quiet", "-am", "Work")
  gitIn(folder, "switch", "--quiet", "main")
  write("plan.md", "moved on\n")
  gitIn(folder, "commit", "--quiet", "-am", "Main")
  gitIn(folder, "switch", "--quiet", "work")
  write("notes.md", "staged\n")
  gitIn(folder, "add", "notes.md")
  write("notes.md", "unstaged\n")
  write("new.md", "new\n")
})

const branchWithWork = Effect.tap(temporaryFolder, (folder) =>
  Effect.sync(() => copyBranchWithWork(folder)),
)

it.effect(
  "snapshots the working tree, staged or not, since the fork point, without touching the index",
  () =>
    Effect.gen(function* () {
      const folder = yield* branchWithWork
      const index = () => gitIn(folder, "ls-files", "--stage")
      const before = index()

      const changes = yield* Changes

      assert.deepStrictEqual(yield* changes.since(folder, "main"), [
        new ChangedFile({
          path: "new.md",
          previousPath: null,
          changeType: "added",
          additions: 1,
          deletions: 0,
          patch: TextPatch.make({ hunks: "@@ -0,0 +1 @@\n+new" }),
        }),
        new ChangedFile({
          path: "notes.md",
          previousPath: null,
          changeType: "modified",
          additions: 1,
          deletions: 1,
          patch: TextPatch.make({ hunks: "@@ -1 +1 @@\n-start\n+unstaged" }),
        }),
      ])
      assert.equal(index(), before)
    }).pipe(Effect.provide(ChangesLive)),
)

it.effect("refuses a base that git would read as an option, and writes no file for it", () =>
  Effect.gen(function* () {
    const folder = yield* branchWithWork
    const victim = join(yield* temporaryFolder, "victim.txt")
    writeFileSync(victim, "precious\n")
    const changes = yield* Changes

    const read = yield* changes.since(folder, `--output=${victim}`).pipe(Effect.exit)

    assert.equal(readFileSync(victim, "utf8"), "precious\n")
    assert.isTrue(Exit.isFailure(read))
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect(
  "keeps renames aligned with the next patch and sees same-size edits at the index timestamp",
  () =>
    Effect.gen(function* () {
      const folder = yield* temporaryFolder

      const committedAt = new Date("2026-01-01T00:00:00Z")

      const writeLogo = (bytes: ReadonlyArray<number>) => {
        writeFileSync(join(folder, "logo.bin"), Buffer.from(bytes))
        utimesSync(join(folder, "logo.bin"), committedAt, committedAt)
      }

      gitIn(folder, "init", "--quiet", "--initial-branch=main")
      gitIn(folder, "config", "core.trustctime", "false")
      writeFileSync(join(folder, "old.md"), "same\n")
      writeFileSync(join(folder, "plan.md"), "first\n")
      writeLogo([0, 1])
      gitIn(folder, "add", ".")
      gitIn(folder, "commit", "--quiet", "-m", "Start")
      gitIn(folder, "switch", "--quiet", "-c", "work")

      const changes = yield* Changes

      assert.deepStrictEqual(yield* changes.since(folder, "main"), [])

      gitIn(folder, "mv", "old.md", "new.md")
      writeLogo([0, 2])
      writeFileSync(join(folder, "plan.md"), "next\n")
      utimesSync(join(folder, ".git", "index"), committedAt, committedAt)

      assert.deepStrictEqual(yield* changes.since(folder, "main"), [
        new ChangedFile({
          path: "logo.bin",
          previousPath: null,
          changeType: "modified",
          additions: 0,
          deletions: 0,
          patch: BinaryFile.make({}),
        }),
        new ChangedFile({
          path: "new.md",
          previousPath: "old.md",
          changeType: "renamed",
          additions: 0,
          deletions: 0,
          patch: NoTextChanges.make({}),
        }),
        new ChangedFile({
          path: "plan.md",
          previousPath: null,
          changeType: "modified",
          additions: 1,
          deletions: 1,
          patch: TextPatch.make({ hunks: "@@ -1 +1 @@\n-first\n+next" }),
        }),
      ])
    }).pipe(Effect.provide(ChangesLive)),
)

it.effect("shows a file that replaced a symlink as one change, and the files after it", () =>
  Effect.gen(function* () {
    const folder = yield* temporaryFolder
    const write = (path: string, text: string) => writeFileSync(join(folder, path), text)

    gitIn(folder, "init", "--quiet", "--initial-branch=main")
    gitIn(folder, "config", "core.symlinks", "false")
    write("link.md", "target.md")
    write("plan.md", "first\n")
    gitIn(folder, "add", ".")
    const link = gitIn(folder, "hash-object", "-w", "link.md").trim()
    gitIn(folder, "update-index", "--cacheinfo", `120000,${link},link.md`)
    gitIn(folder, "commit", "--quiet", "-m", "Start")
    gitIn(folder, "update-index", "--cacheinfo", `100644,${link},link.md`)
    write("link.md", "text\n")
    write("plan.md", "next\n")

    const changes = yield* Changes

    assert.deepStrictEqual(yield* changes.since(folder, "main"), [
      new ChangedFile({
        path: "link.md",
        previousPath: null,
        changeType: "modified",
        additions: 1,
        deletions: 1,
        patch: TextPatch.make({
          hunks: "@@ -1 +0,0 @@\n-target.md\n\\ No newline at end of file\n@@ -0,0 +1 @@\n+text",
        }),
      }),
      new ChangedFile({
        path: "plan.md",
        previousPath: null,
        changeType: "modified",
        additions: 1,
        deletions: 1,
        patch: TextPatch.make({ hunks: "@@ -1 +1 @@\n-first\n+next" }),
      }),
    ])
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("runs neither the monitor nor the hooks that a folder's git config names", () =>
  Effect.gen(function* () {
    const folder = yield* branchWithWork
    const marker = join(yield* temporaryFolder, "ran").replaceAll("\\", "/")
    const changes = yield* Changes

    gitIn(folder, "config", "core.fsmonitor", `echo monitor >> "${marker}"; false`)
    writeFileSync(
      join(folder, ".git", "hooks", "post-index-change"),
      `#!/bin/sh\necho hook >> "${marker}"\n`,
      { mode: 0o755 },
    )
    utimesSync(join(folder, "plan.md"), 1, 1)

    yield* changes.since(folder, "main")
    yield* changes.uncommitted(folder)
    yield* changes.readBranch(folder, "main")
    yield* changes.searchFiles(folder, "")

    assert.isFalse(existsSync(marker))
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("lists a file in a merge conflict once", () =>
  Effect.gen(function* () {
    const folder = yield* temporaryFolder
    const write = (text: string) => writeFileSync(join(folder, "notes.md"), text)

    gitIn(folder, "init", "--quiet", "--initial-branch=main")
    write("start\n")
    gitIn(folder, "add", ".")
    gitIn(folder, "commit", "--quiet", "-m", "Start")
    gitIn(folder, "switch", "--quiet", "-c", "other")
    write("other\n")
    gitIn(folder, "commit", "--quiet", "-am", "Other")
    gitIn(folder, "switch", "--quiet", "main")
    write("main\n")
    gitIn(folder, "commit", "--quiet", "-am", "Main")
    assert.throws(() => gitIn(folder, "merge", "--quiet", "other"))
    assert.equal(gitIn(folder, "diff", "--name-only", "--diff-filter=U"), "notes.md")
    writeFileSync(join(folder, "new.md"), "new\n")

    const changes = yield* Changes

    assert.deepStrictEqual(yield* changes.searchFiles(folder, ""), ["new.md", "notes.md"])
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("reads a folder's branch, its head, and whether it changed anything since its base", () =>
  Effect.gen(function* () {
    const folder = yield* temporaryFolder
    const changes = yield* Changes
    gitIn(folder, "init", "--quiet", "--initial-branch=main")
    gitIn(folder, "commit", "--quiet", "--allow-empty", "-m", "Start")
    gitIn(folder, "switch", "--quiet", "-c", "work")
    gitIn(folder, "commit", "--quiet", "--allow-empty", "-m", "Nothing")
    const read = changes.readBranch(folder, "main")
    const commit = gitIn(folder, "rev-parse", "HEAD")
    const visited = ["main", "work"]

    assert.deepStrictEqual(yield* read, { branch: "work", visited, commit, changed: false })

    writeFileSync(join(folder, "draft.md"), "draft\n")
    assert.deepStrictEqual(yield* read, { branch: "work", visited, commit, changed: true })

    gitIn(folder, "add", ".")
    gitIn(folder, "commit", "--quiet", "-m", "Draft")
    gitIn(folder, "switch", "--quiet", "--detach")
    assert.deepStrictEqual(yield* read, {
      branch: null,
      visited,
      commit: gitIn(folder, "rev-parse", "HEAD"),
      changed: true,
    })
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("counts a new file as uncommitted even when git's config hides new files", () =>
  Effect.gen(function* () {
    const folder = yield* temporaryFolder
    const changes = yield* Changes
    gitIn(folder, "init", "--quiet", "--initial-branch=main")
    gitIn(folder, "config", "status.showUntrackedFiles", "no")
    assert.isFalse(yield* changes.uncommitted(folder))

    writeFileSync(join(folder, "draft.md"), "draft\n")

    assert.isTrue(yield* changes.uncommitted(folder))
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("lists each branch a worktree had checked out, but not the main checkout's", () =>
  Effect.gen(function* () {
    const folder = yield* temporaryFolder
    const worktree = join(folder, "worktree")
    const changes = yield* Changes
    gitIn(folder, "init", "--quiet", "--initial-branch=main")
    gitIn(folder, "commit", "--quiet", "--allow-empty", "-m", "Start")
    gitIn(folder, "switch", "--quiet", "-c", "elsewhere")
    gitIn(folder, "worktree", "add", "--quiet", "-b", "placeholder", worktree, "main")
    gitIn(worktree, "branch", "-m", "placeholder", "part-1")
    gitIn(worktree, "switch", "--quiet", "-c", "part-2")
    gitIn(worktree, "switch", "--quiet", "--detach")
    gitIn(worktree, "switch", "--quiet", "-c", "part-3")

    const { visited } = yield* changes.readBranch(worktree, "main")

    assert.deepStrictEqual(visited, ["part-1", "part-2", "part-3"])
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("lets Git finish reading a branch nobody waits for any more", () => {
  const exiting = Deferred.makeUnsafe<string>()
  let finished = 0

  const git = Layer.mock(Git)({
    run: () => Effect.tap(Deferred.await(exiting), () => Effect.sync(() => finished++)),
  })

  return Effect.gen(function* () {
    const changes = yield* Changes

    const reading = yield* Effect.forkChild(changes.readBranch("folder", "main"), {
      startImmediately: true,
    })

    const stopping = yield* Effect.forkChild(Fiber.interrupt(reading), { startImmediately: true })
    yield* TestClock.adjust("1 second")
    yield* Deferred.succeed(exiting, "")
    yield* Fiber.join(stopping)

    assert.equal(finished, 3)
  }).pipe(Effect.provide(Changes.layer.pipe(Layer.provide(git), Layer.provide(NodeServices.layer))))
})

it.effect("moves a folder's work onto a new branch once, and drops the old branch", () =>
  Effect.gen(function* () {
    const folder = yield* branchWithWork
    const changes = yield* Changes

    assert.equal(yield* changes.useBranch(folder, "work", "fix/notes"), "fix/notes")
    assert.equal(yield* changes.useBranch(folder, "work", "fix/notes"), "fix/notes")

    assert.equal(yield* changes.branch(folder), "fix/notes")
    assert.equal(gitIn(folder, "branch", "--list", "work"), "")
    assert.equal(gitIn(folder, "status", "--porcelain"), "MM notes.md\n?? new.md")
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("keeps the new branch when Git cannot delete the placeholder ref", () =>
  Effect.gen(function* () {
    const folder = yield* branchWithWork
    const changes = yield* Changes
    writeFileSync(join(folder, ".git", "refs", "heads", "work.lock"), "")

    assert.equal(yield* changes.useBranch(folder, "work", "fix/notes"), "fix/notes")
    assert.equal(yield* changes.branch(folder), "fix/notes")
    assert.equal(gitIn(folder, "rev-parse", "work"), gitIn(folder, "rev-parse", "HEAD"))
  }).pipe(Effect.provide(ChangesLive)),
)

it.effect("leaves a folder on a branch it switched to instead of the one Glass would rename", () =>
  Effect.gen(function* () {
    const folder = yield* branchWithWork
    const changes = yield* Changes

    assert.equal(yield* changes.useBranch(folder, "main", "fix/notes"), "work")
    assert.equal(gitIn(folder, "branch", "--list", "fix/notes"), "")
  }).pipe(Effect.provide(ChangesLive)),
)
