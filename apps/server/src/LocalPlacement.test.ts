import { assert, it } from "@effect/vitest"
import { FollowedRepository, localPlace, Thread } from "@glass/contracts"
import { DateTime, Effect, FileSystem, Layer, Stream } from "effect"
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { eventually } from "../test/eventually"
import { isolatedHome } from "../test/harness"
import { testConfig } from "../test/testConfig"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { Git } from "./git"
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

const services = (home: string, moves: Array<readonly [string, string]>) =>
  LocalPlacement.layer.pipe(
    Layer.provideMerge(SettingsStore.layer),
    Layer.provide(git),
    Layer.provide(
      Layer.mock(LocalCheckouts)({
        get: () => Effect.succeed({ path: "clone", remote: null, setupCommand: null }),
      }),
    ),
    Layer.provide(
      Layer.mock(LocalAgentHost)({ unhost: () => Effect.void, harnesses: Stream.never }),
    ),
    Layer.provide(testConfig({ GLASS_TOKEN: "unused", GLASS_HOME: home })),
    Layer.provideMerge(
      wrappedFileSystem((fs: FileSystem.FileSystem) => ({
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

const remove = Effect.fnUntraced(function* (id: string, folder: string) {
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

  yield* (yield* LocalPlacement).remove({ thread, folder, forReview: false })
})

it.live("makes each worktree in the folder chosen then, and removes it within that folder", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const [first, second] = [join(home, "first"), join(home, "second")]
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

      assert.deepStrictEqual(moves, [
        [byDefault, join(dataDirectory, "removed", "a")],
        [inFirst, join(first, ".glass-removed", "b")],
        [inSecond, join(second, ".glass-removed", "c")],
      ])
      assert.isTrue(existsSync(byDefaultAgain))
    }).pipe(Effect.provide(services(home, moves)))

    const leftover = join(first, ".glass-removed", "b", "node_modules")
    mkdirSync(leftover, { recursive: true })

    yield* eventually(
      Effect.sync(() => assert.deepStrictEqual(readdirSync(join(first, ".glass-removed")), [])),
    ).pipe(Effect.provide(services(home, moves)))
  }),
)

it.live("refuses a folder it can't use, both when it's chosen and when a Thread starts", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const chosen = join(home, "chosen")
    const file = join(home, "file")
    writeFileSync(file, "")

    yield* Effect.gen(function* () {
      const relativePath = yield* choose("worktrees").pipe(Effect.flip)
      assert.include(relativePath.message, "isn't a full path")

      const insideFile = yield* choose(join(file, "worktrees")).pipe(Effect.flip)
      assert.include(insideFile.message, "Glass can't make folders in")

      yield* choose(chosen)
      yield* Effect.promise(() => rm(chosen, { recursive: true }))
      writeFileSync(chosen, "")

      const started = yield* place("a").pipe(Effect.flip)
      assert.include(started.message, "Glass can't make folders in")
      assert.isFalse(existsSync(join(home, ".project-glass", "worktrees")))
    }).pipe(Effect.provide(services(home, [])))
  }),
)
