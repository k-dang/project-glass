import { NodeServices } from "@effect/platform-node"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { mkdirSync, symlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileSystemFailure, wrappedFileSystem } from "../../test/wrappedFileSystem"
import { isInside } from "./FolderFiles"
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

it.effect("asks before an edit in .git or .pi, whichever name Windows opens it by", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const folder = yield* fs.makeTempDirectoryScoped()
    mkdirSync(join(folder, "nested", ".git"), { recursive: true })
    symlinkSync(join(folder, "nested", ".git"), join(folder, "linked"), "junction")

    const asks = (path: string) =>
      rulingOn(
        JSON.stringify({ toolName: "write", source: "builtin:write", input: { path } }),
        "acceptEdits",
        folder,
      ).pipe(Effect.map(({ _tag }) => _tag === "Ask"))

    const guarded = [
      ".git",
      join(folder, ".git"),
      ".git/config",
      ".GIT/config",
      "nested/.git/hooks/post-checkout",
      "linked/config",
      ".git./config",
      ".git . /config",
      ".git::$INDEX_ALLOCATION/config",
      ".git:stream",
      "GIT~1",
      "GI1A2B~1/config",
      ".pi/extensions/run.ts",
      ".PI./settings.json",
    ]

    const ordinary = [".gitignore", ".github/workflows/ci.yml", "git/config", "x.git/HEAD", ".pipe"]

    assert.deepStrictEqual(yield* Effect.filter([...guarded, ...ordinary], asks), guarded)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.effect("asks before an edit through a link to a network, without opening it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
    const remote = join(folder, "remote")
    mkdirSync(join(folder, ".git"))
    symlinkSync("remote", join(folder, "hop"), "dir")
    symlinkSync(join(folder, ".git", "missing"), join(folder, "dangling"), "junction")
    symlinkSync(join(folder, "missing"), join(folder, "inner"), "junction")
    const opened: Array<string> = []

    const leadsAway = (path: string) =>
      [remote, join(folder, "hop")].some((link) => path === link || isInside(link, path))

    // WARNING: this must stay between the test and the disk, or a failing test signs in to a network host.
    const guarded = wrappedFileSystem((disk) => {
      return {
        lstat: (path) => {
          if (path === remote)
            return Effect.map(disk.lstat(folder), (info) => ({ ...info, type: "SymbolicLink" }))

          if (path !== join(folder, "hop") && leadsAway(path)) {
            opened.push(path)

            return fileSystemFailure("lstat", "NotFound")
          }

          return disk.lstat(path)
        },
        realPath: (path) => {
          if (!leadsAway(path)) return disk.realPath(path)

          opened.push(path)

          return fileSystemFailure("realPath", "NotFound")
        },
        readLink: (path) => {
          if (path === remote) return Effect.succeed(String.raw`\\evil.example\share`)

          if (path !== join(folder, "hop") && leadsAway(path)) {
            opened.push(path)

            return fileSystemFailure("readLink", "NotFound")
          }

          return disk.readLink(path)
        },
      }
    })

    for (const path of [
      "remote",
      "remote/x.md",
      "hop/x.md",
      "dangling",
      "dangling/x.md",
      "inner",
      "inner/x.md",
    ]) {
      const { _tag } = yield* rulingOn(
        JSON.stringify({ toolName: "write", source: "builtin:write", input: { path } }),
        "acceptEdits",
        folder,
      ).pipe(Effect.provide(guarded))

      assert.equal(_tag, "Ask", path)
    }

    assert.isEmpty(opened)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.effect("asks before an edit if the file or link could not be inspected", () =>
  Effect.gen(function* () {
    const root = resolve("thread")
    const file = join(root, "notes.md")

    const edit = rulingOn(
      JSON.stringify({ toolName: "write", source: "builtin:write", input: { path: file } }),
      "acceptEdits",
      root,
    )

    for (const denied of ["realPath", "readLink"]) {
      const fs = FileSystem.makeNoop({
        realPath: (path) =>
          path === root
            ? Effect.succeed(root)
            : fileSystemFailure(
                "realPath",
                denied === "realPath" ? "PermissionDenied" : "NotFound",
              ),
        readLink: () =>
          fileSystemFailure("readLink", denied === "readLink" ? "PermissionDenied" : "NotFound"),
      })

      const result = yield* edit.pipe(Effect.provideService(FileSystem.FileSystem, fs))

      assert.equal(result._tag, "Ask", denied)
    }
  }),
)
