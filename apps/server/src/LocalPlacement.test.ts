import { assert, it } from "@effect/vitest"
import { FollowedRepository, localPlace, Thread } from "@glass/contracts"
import { DateTime, Effect, FileSystem, Layer, Stream } from "effect"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { isolatedHome } from "../test/harness"
import { testConfig } from "../test/testConfig"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { DatabaseLive } from "./Database"
import { Git, GitFailed } from "./git"
import { LocalAgentHost } from "./LocalAgentHost"
import { LocalCheckouts } from "./LocalCheckouts"
import { LocalPlacement } from "./LocalPlacement"
import { SettingsStore } from "./SettingsStore"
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
  disconnected = false,
  usersGit = git,
) =>
  LocalPlacement.layer.pipe(
    Layer.provideMerge(SettingsStore.layer),
    Layer.provide(usersGit),
    Layer.provide(
      Layer.mock(LocalCheckouts)({
        get: () => Effect.succeed({ path: "clone", remote: null, setupCommand: null }),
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
          fs.rename(from, to).pipe(Effect.tap(() => Effect.sync(() => moves.push([from, to])))),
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
    Effect.provide(Layer.unwrap(Effect.map(isolatedHome, (home) => services(home, [], true)))),
  ),
)

it.live("removes a review's checkout even when the Local checkout of its repository is gone", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const folder = join(home, "review")
    mkdirSync(folder)

    const goneCheckout = Layer.mock(Git)({
      run: (_cwd, args) =>
        Effect.fail(
          new GitFailed({ args: [...args], code: 128, stderr: "fatal: cannot change to 'clone'" }),
        ),
    })

    yield* Effect.gen(function* () {
      const placement = yield* LocalPlacement
      yield* placement.remove({ ...(yield* placed("a", folder)), forReview: true })
    }).pipe(Effect.provide(services(home, [], false, goneCheckout)))

    assert.isFalse(existsSync(folder))
  }),
)
