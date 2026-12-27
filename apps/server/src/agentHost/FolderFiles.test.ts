import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { BinaryFile, ImageFile, TextFile } from "@glass/contracts"
import { Effect, FileSystem, Layer } from "effect"
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, join, sep } from "node:path"
import { wrappedFileSystem } from "../../test/wrappedFileSystem"
import { wideEvents } from "../wideEvents"
import { FolderFiles, isInside } from "./FolderFiles"
import { HostThreadError } from "./protocol"

it.effect("finds and reads a folder's files by kind, refusing paths that leave it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const outside = yield* fs.makeTempDirectoryScoped({ prefix: "glass-outside-" })
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "glass-read-" })
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0)

    writeFileSync(join(outside, "secret.txt"), "secret\n")
    writeFileSync(join(folder, "artifact.html"), "<h1>Hi</h1>\n")
    writeFileSync(join(folder, "chart.png"), png)
    writeFileSync(join(folder, "data.bin"), Uint8Array.of(1, 0, 2))
    mkdirSync(join(folder, "docs"))
    writeFileSync(join(folder, "docs", "plan.md"), "# Plan\n")
    symlinkSync(join(outside, "secret.txt"), join(folder, "linked.txt"))

    const files = yield* FolderFiles
    const read = (path: string) => files.read(folder, path)

    assert.deepStrictEqual(yield* read("artifact.html"), TextFile.make({ text: "<h1>Hi</h1>\n" }))
    assert.deepStrictEqual(
      yield* read("chart.png"),
      ImageFile.make({ mediaType: "image/png", data: Buffer.from(png).toString("base64") }),
    )
    assert.deepStrictEqual(yield* read("data.bin"), BinaryFile.make({}))
    assert.deepStrictEqual(yield* read(join(folder, "data.bin")), BinaryFile.make({}))

    assert.deepStrictEqual(
      yield* files.existing(folder, ["chart.png", "missing.md", "linked.txt", "artifact.html"]),
      ["chart.png", "artifact.html"],
    )

    assert.deepStrictEqual(
      yield* files.placed(folder, [
        join(folder, "docs", "plan.md"),
        "./chart.png",
        join(folder, "missing.md"),
        "linked.txt",
      ]),
      [
        { path: "docs/plan.md", found: true },
        { path: "chart.png", found: true },
        { path: "missing.md", found: false },
        { path: "linked.txt", found: false },
      ],
    )

    const lines: Array<string> = []

    const failed = yield* read("private-note.md").pipe(
      Effect.flip,
      Effect.provide(wideEvents("agent-host", (line) => lines.push(line))),
    )

    assert.include(failed.message, "private-note.md")
    assert.lengthOf(lines, 1)
    assert.include(lines[0], "Couldn't read private-note.md in the Thread's folder.")
    assert.include(lines[0], "ENOENT")

    for (const path of [
      "../" + basename(outside) + "/secret.txt",
      join(outside, "secret.txt"),
      "linked.txt",
      ".",
    ])
      assert.instanceOf(yield* Effect.flip(read(path)), HostThreadError)
  }).pipe(Effect.provide(FolderFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
)

it.effect("never opens a path or link that leads outside the folder, even to a network", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "glass-read-" })
    const root = yield* fs.realPath(folder)
    const remote = join(root, "remote")

    writeFileSync(join(folder, "plan.md"), "# Plan\n")
    symlinkSync("remote", join(folder, "hop"), "dir")

    const guarded =
      <A, E>(open: (path: string) => Effect.Effect<A, E>) =>
      (path: string) =>
        path === folder || (isInside(root, path) && path !== remote && !isInside(remote, path))
          ? open(path)
          : Effect.die(`Opened ${path}`)

    const readLink = guarded(fs.readLink)

    const guardedFileSystem = wrappedFileSystem(() => ({
      readLink: (path) =>
        path === remote ? Effect.succeed("//evil.example/share") : readLink(path),
      realPath: guarded(fs.realPath),
    }))

    const outside = [
      String.raw`\\evil.example\share\x.png`,
      "//evil.example/share/x.png",
      String.raw`/\evil.example\share\x.png`,
      String.raw`\\?\UNC\evil.example\share\x.png`,
      join(folder, "..", "x.png"),
      "remote",
      "remote/x.png",
      "hop/x.png",
    ]

    yield* Effect.gen(function* () {
      const files = yield* FolderFiles

      assert.deepStrictEqual(yield* files.existing(folder, [...outside, "plan.md"]), ["plan.md"])

      for (const path of outside) {
        yield* Effect.flip(files.read(folder, path))
        yield* Effect.flip(files.readPart(folder, path, 0, 1))
      }
    }).pipe(Effect.provide(FolderFiles.layer.pipe(Layer.provide(guardedFileSystem))))
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.effect("reads through links that stay in the folder, itself linked or not", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "glass-read-" })
    const real = join(home, "real")
    const linked = join(home, "linked")

    mkdirSync(real)
    writeFileSync(join(real, "plan.md"), "# Plan\n")
    symlinkSync(real, linked, "junction")
    mkdirSync(join(real, "docs"))
    symlinkSync(join("..", "plan.md"), join(real, "docs", "relative.md"))
    symlinkSync(join(linked, "docs"), join(real, "again"), "junction")
    symlinkSync("loop.md", join(real, "loop.md"))
    mkdirSync(join(real, "docs", "nested"))
    writeFileSync(join(real, "docs", "plan.md"), "# Docs plan\n")
    symlinkSync(join("docs", "nested"), join(real, "alias"), "dir")
    symlinkSync(["alias", "..", "plan.md"].join(sep), join(real, "up.md"), "file")

    const files = yield* FolderFiles
    const plan = TextFile.make({ text: "# Plan\n" })

    assert.deepStrictEqual(yield* files.read(linked, join(linked, "plan.md")), plan)
    assert.deepStrictEqual(
      yield* files.read(linked, join(yield* fs.realPath(real), "plan.md")),
      plan,
    )
    assert.deepStrictEqual(yield* files.read(linked, "again/relative.md"), plan)
    assert.deepStrictEqual(yield* files.read(real, "docs/relative.md"), plan)
    assert.deepStrictEqual(
      yield* files.read(real, "up.md"),
      TextFile.make({ text: readFileSync(join(real, "up.md"), "utf8") }),
    )
    assert.instanceOf(yield* Effect.flip(files.read(linked, "loop.md")), HostThreadError)
  }).pipe(Effect.provide(FolderFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
)
