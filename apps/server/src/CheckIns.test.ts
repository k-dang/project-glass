import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { ChangedFile, TextPatch } from "@glass/contracts"
import { Duration, Effect, FileSystem, Layer, Predicate } from "effect"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { join, resolve, toNamespacedPath } from "node:path"
import { vi } from "vite-plus/test"
import { gitIn } from "../test/gitRepositories"
import { until } from "../test/until"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { isInside } from "./agentHost/FolderFiles"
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
    Effect.provide(NodeServices.layer),
  ),
)

const CheckInsLive = CheckIns.layer.pipe(
  Layer.provide(Changes.layer),
  Layer.provide(Git.layer),
  Layer.provide(Layer.mock(FeedbackNotes)({})),
  Layer.provideMerge(NodeServices.layer),
)

const repositoryIn = (path: string) => {
  mkdirSync(path, { recursive: true })
  gitIn(path, "init", "--quiet", "--initial-branch=main")
  writeFileSync(join(path, "notes.md"), "start\n")
  gitIn(path, "add", ".")
  gitIn(path, "commit", "--quiet", "-m", "Start")
}

const changedRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "glass-check-in-" }))
  const project = join(home, "project")
  const marker = join(home, "ran").replaceAll("\\", "/")
  repositoryIn(project)
  writeFileSync(join(project, ".gitattributes"), "*.md filter=mark\n")
  writeFileSync(join(project, "notes.md"), "changed\n")

  return { home, project, marker, command: `echo ran >> "${marker}"; cat` }
})

const checkIn = (project: string) =>
  Effect.gen(function* () {
    const checkIns = yield* CheckIns

    const asked = yield* checkIns.ask({
      folder: project,
      baseRef: "main",
      session: "agent",
      asyncOwner: "agent",
      askedBy: "agent",
      summary: null,
      timeout: Duration.hours(1),
    })

    if (!Predicate.isTagged(asked, "Pending"))
      return yield* Effect.die(`The Check-in ended as ${asked._tag}`)

    return yield* checkIns.changes(asked.requestId)
  })

it.effect("reviews a folder reached through a local link as the folder it leads to", () =>
  Effect.gen(function* () {
    const { home, project } = yield* changedRepository
    const linked = join(home, "linked")
    symlinkSync(project, linked, "junction")

    const { files } = yield* checkIn(linked)
    const checkIns = yield* CheckIns
    const waiting = yield* until(checkIns.watch(), (items) => items.length > 0)

    assert.include(
      files.map(({ path }) => path),
      "notes.md",
    )
    assert.deepStrictEqual(
      waiting.map((shown) => shown.folder),
      [project],
    )
  }).pipe(Effect.provide(CheckInsLive)),
)

it.effect("refuses a folder with .. in its path, which would skip the link before it", () =>
  Effect.gen(function* () {
    const { project } = yield* changedRepository

    const { message } = yield* Effect.flip(checkIn(`${project}/link/..`))

    assert.include(message, 'contains ".."')
  }).pipe(Effect.provide(CheckInsLive)),
)

it.effect.runIf(process.platform === "win32")(
  "never starts git in a folder on a network host, or opens a link to one",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      const remote = join(home, "remote")
      const hop = join(home, "hop")
      const dotted = `${hop}.`
      symlinkSync(remote, hop, "junction")
      mkdirSync(toNamespacedPath(dotted))

      const guarded =
        <A, E>(open: (path: string) => Effect.Effect<A, E>) =>
        (path: string) =>
          [remote, hop].some((link) => isInside(link, path)) || /^[\\/]{2}/.test(path)
            ? Effect.die(`Opened ${path}`)
            : open(path)

      const lstat = guarded(fs.lstat)
      const readLink = guarded(fs.readLink)

      const guardedFileSystem = wrappedFileSystem(() => ({
        lstat: (path) => lstat(path === remote ? hop : path),
        readLink: (path) =>
          path === remote ? Effect.succeed("//evil.example/share") : readLink(path),
        stat: guarded(fs.stat),
        realPath: guarded(fs.realPath),
      }))

      const guardedCheckIns = CheckIns.layer.pipe(
        Layer.provide(Layer.mock(Git)({ run: (path) => Effect.die(`Started git in ${path}`) })),
        Layer.provide(Layer.mock(Changes)({})),
        Layer.provide(Layer.mock(FeedbackNotes)({})),
        Layer.provide(guardedFileSystem),
      )

      yield* Effect.gen(function* () {
        for (const path of [
          String.raw`\\evil.example\share\repo`,
          "//evil.example/share/repo",
          String.raw`\\?\UNC\evil.example\share\repo`,
          String.raw`\\wsl$\Ubuntu\repo`,
          remote,
          join(remote, "repo"),
          join(hop, "repo"),
          dotted,
        ]) {
          const { message } = yield* Effect.flip(checkIn(path))
          assert.include(message, "is on a network host")
        }
      }).pipe(Effect.provide(guardedCheckIns))
    }).pipe(Effect.provide(NodeServices.layer)),
)

const nestedIn = (project: string) => {
  const nested = join(project, "nested")
  repositoryIn(nested)
  gitIn(project, "-c", "advice.addEmbeddedRepo=false", "add", "nested")
  gitIn(project, "commit", "--quiet", "-m", "Nest")

  return nested
}

const filterChangedNotes = (repository: string, command: string) => {
  writeFileSync(join(repository, ".git", "info", "attributes"), "*.md filter=mark\n")
  writeFileSync(join(repository, "notes.md"), "START\n")
  utimesSync(join(repository, "notes.md"), 1, 1)
  gitIn(repository, "config", "filter.mark.clean", command)
}

const filterPlaces = {
  "the local config": ({ project, command }) =>
    gitIn(project, "config", "filter.mark.clean", command),
  "a filter with a line separator in its name": ({ project, command }) => {
    writeFileSync(join(project, ".gitattributes"), "*.md filter=mark\u2028\n")
    gitIn(project, "config", "filter.mark\u2028.clean", command)
  },
  "a Git LFS extension, which the global LFS filter runs,": ({ project, command }) =>
    gitIn(project, "config", "lfs.extension.mark.clean", command),
  "a Git LFS extension hidden in another setting's value": ({ project, command }) =>
    gitIn(project, "config", "notes.mark", `x\nlfs.extension.mark.clean=${command}`),
  "a Git LFS extension hidden in a section's name": ({ project, command }) =>
    gitIn(project, "config", `lfs.extension.mark.clean=${command} .text`, "x"),
  "a file the local config includes": ({ project, home, command }) => {
    const included = join(home, "included")
    gitIn(home, "config", "--file", included, "filter.mark.process", command)
    gitIn(project, "config", "includeIf.onbranch:main.path", included.replaceAll("\\", "/"))
  },
  "the worktree's config": ({ project, command }) => {
    gitIn(project, "config", "extensions.worktreeConfig", "true")
    gitIn(project, "config", "--worktree", "filter.mark.clean", command)
  },
  "a nested repository's config": ({ project, command }) =>
    filterChangedNotes(nestedIn(project), command),
  "a repository in the working tree that a nested one keeps elsewhere": ({
    project,
    home,
    command,
  }) => {
    const nested = nestedIn(project)
    const elsewhere = join(home, "elsewhere")
    const inner = join(elsewhere, "inner")
    repositoryIn(inner)
    gitIn(nested, "config", "core.worktree", elsewhere)
    gitIn(elsewhere, "--git-dir", join(nested, ".git"), "add", "inner")
    filterChangedNotes(inner, command)
  },
} satisfies Record<string, (repository: Effect.Success<typeof changedRepository>) => void>

for (const [place, define] of Object.entries(filterPlaces))
  it.effect(`refuses a Check-in when ${place} defines a filter command`, () =>
    Effect.gen(function* () {
      const repository = yield* changedRepository
      const { project, marker } = repository
      define(repository)

      const refusal = yield* checkIn(project).pipe(
        Effect.match({ onFailure: ({ message }) => message, onSuccess: () => "" }),
      )

      assert.isFalse(existsSync(marker), "the filter ran")
      assert.match(refusal, /the command that .*mark.* names in the git config/s)
    }).pipe(Effect.provide(CheckInsLive)),
  )

it.effect("reads a Check-in through a filter from the user's global config", () =>
  Effect.gen(function* () {
    const { home, project } = yield* changedRepository
    const config = join(home, "global")
    gitIn(home, "config", "--file", config, "filter.mark.clean", "tr a-z A-Z")
    vi.stubEnv("GIT_CONFIG_GLOBAL", config)

    const { files } = yield* checkIn(project)
    const notes = files.find(({ path }) => path === "notes.md")

    assert.deepStrictEqual(notes?.patch, TextPatch.make({ hunks: "@@ -1 +1 @@\n-start\n+CHANGED" }))
  }).pipe(Effect.provide(CheckInsLive)),
)

const fetchingFor = (project: string, marker: string, missing: string) => {
  const hash = gitIn(project, "rev-parse", missing)
  const object = join(project, ".git", "objects", hash.slice(0, 2), hash.slice(2))
  chmodSync(object, 0o666)
  rmSync(object)

  for (const [name, value] of [
    ["core.repositoryFormatVersion", "1"],
    ["extensions.partialClone", "origin"],
    ["remote.origin.promisor", "true"],
    ["remote.origin.url", project.replaceAll("\\", "/")],
    ["remote.origin.uploadpack", `echo ran >> "${marker}"; git-upload-pack`],
  ] as const)
    gitIn(project, "config", name, value)
}

for (const [missing, object] of [
  ["file", "HEAD:notes.md"],
  ["base commit", "main"],
] as const)
  it.effect(
    `fetches no missing ${missing} for a Check-in, since the folder's config names the command`,
    () =>
      Effect.gen(function* () {
        const { project, marker } = yield* changedRepository
        fetchingFor(project, marker, object)

        const { message } = yield* Effect.flip(checkIn(project))

        assert.isFalse(existsSync(marker), "the fetch command ran")
        assert.include(message, "in a partial clone")
      }).pipe(Effect.provide(CheckInsLive)),
  )

it.effect("fetches no missing folder while it looks for a Check-in's filters", () =>
  Effect.gen(function* () {
    const { project, marker } = yield* changedRepository
    mkdirSync(join(project, "left-out"))
    writeFileSync(join(project, "left-out", "file.txt"), "text\n")
    gitIn(project, "add", "left-out")
    gitIn(project, "commit", "--quiet", "-m", "Add a folder")
    gitIn(project, "sparse-checkout", "set", "--cone", "--sparse-index", "kept")
    fetchingFor(project, marker, "HEAD:left-out")

    const { message } = yield* Effect.flip(checkIn(project))

    assert.isFalse(existsSync(marker), "the fetch command ran")
    assert.include(message, "couldn't read the changes")
  }).pipe(Effect.provide(CheckInsLive)),
)

it.effect("runs no diff command that a nested repository's config names", () =>
  Effect.gen(function* () {
    const { project, marker } = yield* changedRepository
    const nested = nestedIn(project)
    writeFileSync(join(nested, "notes.md"), "next\n")
    gitIn(nested, "commit", "--quiet", "-am", "Next")
    gitIn(nested, "config", "diff.external", `echo ran >> "${marker}"; :`)
    gitIn(project, "config", "diff.submodule", "diff")

    yield* checkIn(project)

    assert.isFalse(existsSync(marker))
  }).pipe(Effect.provide(CheckInsLive)),
)
