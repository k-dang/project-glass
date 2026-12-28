import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it, vi } from "@effect/vitest"
import { FollowedRepository, localPlace, Thread } from "@glass/contracts"
import { DateTime, Effect, FileSystem, Layer, Stream } from "effect"
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs"
import fsPromises, { rm } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { join } from "node:path"
import { gitIn } from "../test/gitRepositories"
import { isolatedHome } from "../test/harness"
import { testConfig } from "../test/testConfig"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { DatabaseLive } from "./Database"
import { Git, GitFailed } from "./git"
import { LocalAgentHost } from "./LocalAgentHost"
import { LocalCheckouts } from "./LocalCheckouts"
import { LocalPlacement } from "./LocalPlacement"
import { SettingsStore } from "./SettingsStore"
import { threadWith } from "./threadRows"
import { chooseWorktreesFolder } from "./worktreesFolder"

const repository = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })

const checkout = { repository, baseBranch: "main" }

const git = Layer.mock(Git)({
  run: (_cwd, args) =>
    Effect.sync(() => {
      const folder = args.at(-2)

      if (args.includes("add") && folder !== undefined) mkdirSync(folder, { recursive: true })

      return ""
    }),
})

const services = (
  home: string,
  moves: Array<readonly [string, string]>,
  {
    disconnected = false,
    movable = true,
    usersGit = git,
    clone = "clone",
  }: {
    readonly disconnected?: boolean
    readonly movable?: boolean
    readonly usersGit?: Layer.Layer<Git>
    readonly clone?: string
  } = {},
) =>
  LocalPlacement.layer.pipe(
    Layer.provideMerge(SettingsStore.layer),
    Layer.provide(usersGit),
    Layer.provide(
      Layer.mock(LocalCheckouts)({
        get: () => Effect.succeed({ path: clone, remote: null, setupCommand: null }),
      }),
    ),
    Layer.provide(
      Layer.mock(LocalAgentHost)({ unhost: () => Effect.void, harnesses: Stream.never }),
    ),
    Layer.provide(DatabaseLive),
    Layer.provide(testConfig({ GLASS_TOKEN: "unused", GLASS_HOME: home })),
    Layer.provideMerge(
      wrappedFileSystem((fs: FileSystem.FileSystem) => ({
        access: (path) => (disconnected ? fs.access(join(home, "no-drive")) : fs.access(path)),
        rename: (from, to) =>
          (movable ? fs.rename(from, to) : fs.rename(join(home, "missing"), to)).pipe(
            Effect.tap(() => Effect.sync(() => moves.push([from, to]))),
          ),
      })),
    ),
  )

const choose = (folder: string | null) =>
  Effect.flatMap(SettingsStore, (settings) => chooseWorktreesFolder(settings, folder))

const place = (id: string) =>
  Effect.flatMap(LocalPlacement, (placement) => placement.place(id, checkout, `agent/${id}`)).pipe(
    Effect.map(({ folder }) => folder),
  )

const placed = Effect.fnUntraced(function* (id: string, folder: string) {
  const thread = new Thread({
    id,
    name: id,
    place: localPlace,
    checkout,
    branch: `agent/${id}`,
    harness: "pi",
    model: null,
    effort: null,
    permissionMode: null,
    localSkills: false,
    createdAt: yield* DateTime.now,
    sandbox: null,
  })

  return { thread, folder, forReview: false }
})

const remove = Effect.fnUntraced(function* (id: string, folder: string) {
  yield* (yield* LocalPlacement).remove(yield* placed(id, folder))
})

it.live("makes each worktree in the folder chosen then, and removes it beside where it was", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const [first, second] = [join(home, "first"), join(home, "second")]
    mkdirSync(first)
    mkdirSync(second)
    const moves: Array<readonly [string, string]> = []

    yield* Effect.gen(function* () {
      const byDefault = yield* place("a")
      yield* choose(first)
      const inFirst = yield* place("b")
      yield* choose(second)
      const inSecond = yield* place("c")
      yield* choose(null)
      const byDefaultAgain = yield* place("d")

      const branches = join("glass-demo", "greeter", "agent")
      const dataDirectory = join(home, ".project-glass")
      assert.deepStrictEqual(
        [byDefault, inFirst, inSecond, byDefaultAgain],
        [
          join(dataDirectory, "worktrees", branches, "a"),
          join(first, branches, "b"),
          join(second, branches, "c"),
          join(dataDirectory, "worktrees", branches, "d"),
        ],
      )

      moves.length = 0
      yield* remove("a", byDefault)
      yield* remove("b", inFirst)
      yield* remove("c", inSecond)

      assert.deepStrictEqual(
        moves.map(([from, to]) => [from, to.replace(/[0-9a-f]{8}$/, "")]),
        [byDefault, inFirst, inSecond].map((folder) => [folder, `${folder}.removed-`]),
      )
      assert.isTrue(existsSync(byDefaultAgain))
    }).pipe(Effect.provide(services(home, moves)))
  }),
)

it.live("refuses a folder it can't use, both when it's chosen and when a Thread starts", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const chosen = join(home, "chosen")

    yield* Effect.gen(function* () {
      const relativePath = yield* choose("worktrees").pipe(Effect.flip)
      assert.include(relativePath.message, "isn't a full path")

      const missing = yield* choose(chosen).pipe(Effect.flip)
      assert.include(missing.message, "Glass can't make folders in")
      assert.isFalse(existsSync(chosen))

      mkdirSync(chosen)
      yield* choose(chosen)
      yield* Effect.promise(() => rm(chosen, { recursive: true }))
      writeFileSync(chosen, "")

      const started = yield* place("a").pipe(Effect.flip)
      assert.include(started.message, "Glass can't make folders in")
      assert.isFalse(existsSync(join(home, ".project-glass", "worktrees")))
    }).pipe(Effect.provide(services(home, [])))
  }),
)

it.live("neither checks nor removes a worktree while its drive isn't there", () =>
  Effect.gen(function* () {
    const placement = yield* LocalPlacement

    const refused = yield* placement
      .hostIfPrepared(yield* placed("a", "/worktree"))
      .pipe(Effect.flip)

    assert.include(refused.message, "Couldn't check the Thread's worktree")

    const kept = yield* remove("a", "/worktree").pipe(Effect.flip)
    assert.include(kept.message, "Connect its drive")
  }).pipe(
    Effect.provide(
      Layer.unwrap(Effect.map(isolatedHome, (home) => services(home, [], { disconnected: true }))),
    ),
  ),
)

it.live("removes a review's checkout without running git in the user's Local checkout", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const folder = join(home, "review")
    mkdirSync(folder)

    yield* Effect.gen(function* () {
      const placement = yield* LocalPlacement
      yield* placement.remove({ ...(yield* placed("a", folder)), forReview: true })
    }).pipe(Effect.provide(services(home, [], { usersGit: Layer.mock(Git)({}) })))

    assert.isFalse(existsSync(folder))
  }),
)

const realGit = Git.layer.pipe(Layer.provide(NodeServices.layer))

const commitDetached = (folder: string) => {
  gitIn(folder, "switch", "--quiet", "--detach")
  gitIn(folder, "commit", "--quiet", "--allow-empty", "-m", folder)

  return gitIn(folder, "rev-parse", "HEAD")
}

it.live("keeps commits that are on no branch when it removes their worktree", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const clone = join(home, "clone")
    mkdirSync(clone)
    gitIn(clone, "init", "--quiet", "--initial-branch=main")
    gitIn(clone, "commit", "--quiet", "--allow-empty", "-m", "Start")

    const branches = () =>
      gitIn(clone, "for-each-ref", "--format=%(refname:strip=2)", "refs/heads").split("\n")

    yield* Effect.gen(function* () {
      const [first, second, third, fourth] = [
        yield* place("a"),
        yield* place("b"),
        yield* place("c"),
        yield* place("d"),
      ]

      const firstCommit = commitDetached(first)
      yield* remove("a", first)
      assert.equal(gitIn(clone, "rev-parse", "agent/a-detached"), firstCommit)

      gitIn(clone, "branch", "agent/b-detached", "main")
      const secondCommit = commitDetached(second)
      const placement = yield* LocalPlacement
      const onNoBranch = yield* placed("b", second)
      yield* placement.remove({
        ...onNoBranch,
        thread: threadWith(onNoBranch.thread, { branch: null }),
      })
      assert.equal(gitIn(clone, "rev-parse", "agent/b-detached-2"), secondCommit)

      const thirdCommit = commitDetached(third)
      yield* Effect.promise(() => rm(third, { recursive: true }))
      yield* remove("c", third)
      assert.equal(gitIn(clone, "rev-parse", "agent/c-detached"), thirdCommit)

      gitIn(fourth, "switch", "--quiet", "--detach")
      yield* remove("d", fourth)

      assert.deepStrictEqual(branches(), [
        "agent/a",
        "agent/a-detached",
        "agent/b",
        "agent/b-detached",
        "agent/b-detached-2",
        "agent/c",
        "agent/c-detached",
        "agent/d",
        "main",
      ])
    }).pipe(Effect.provide(services(home, [], { usersGit: realGit, clone })))
  }),
)

it.live("keeps the worktree when it can't save the commits in it that are on no branch", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const folder = join(home, "worktree")
    mkdirSync(folder)

    const refusing = Layer.mock(Git)({
      run: (_cwd, args) =>
        args[0] === "branch"
          ? Effect.fail(new GitFailed({ args: [...args], code: 128, stderr: "" }))
          : Effect.succeed(
              args[0] === "worktree"
                ? `worktree ${realpathSync(folder)}\nHEAD abc\ndetached`
                : "abc",
            ),
    })

    const failure = yield* remove("a", folder).pipe(
      Effect.flip,
      Effect.provide(services(home, [], { usersGit: refusing })),
    )

    assert.include(failure.message, "Couldn't save the commits")
    assert.isTrue(existsSync(folder))
  }),
)

const refusingDeletes = (code: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      vi.spyOn(fsPromises, "readdir").mockRejectedValue(Object.assign(new Error(code), { code }))
      syncBuiltinESMExports()
    }),
    () =>
      Effect.sync(() => {
        vi.mocked(fsPromises.readdir).mockRestore()
        syncBuiltinESMExports()
      }),
  )

it.live("says a program is using a folder only when that's why it can't be removed", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const folder = join(home, "worktree")
    mkdirSync(folder)

    const refusedWith = (code: string) =>
      refusingDeletes(code).pipe(
        Effect.andThen(remove("a", folder)),
        Effect.flip,
        Effect.scoped,
        Effect.map(({ message }) => message),
        Effect.provide(services(home, [], { movable: false })),
      )

    assert.equal(
      yield* refusedWith("EBUSY"),
      `A program is still using a's folder, ${folder}. Close that program, then try again.`,
    )
    assert.equal(yield* refusedWith("EPERM"), "Couldn't remove a's folder. Try again.")
  }),
)
