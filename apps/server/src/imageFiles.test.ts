import { NodeFileSystem } from "@effect/platform-node"
import { assert, describe, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { basename, join } from "node:path"
import { demoSketch, readDemoImage } from "../test/demoImages"
import { MAX_IMAGE_BYTES, readImageFiles } from "./imageFiles"

const refusalOf = (...paths: ReadonlyArray<string>) =>
  readImageFiles(paths).pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  )

describe("readImageFiles", () => {
  it.effect("takes an image's type from its bytes, not its name", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = join(yield* fs.makeTempDirectoryScoped(), "sketch.jpg")
      yield* fs.writeFile(path, readDemoImage("sketch"))

      assert.deepStrictEqual(yield* readImageFiles([path]), [demoSketch()])
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )

  it.effect("refuses what isn't an image file of its own on this device", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const folder = yield* fs.makeTempDirectoryScoped()
      const secret = join(folder, "secret.png")
      yield* fs.writeFileString(secret, "API_KEY=abc123")
      const image = join(folder, "image.png")
      yield* fs.writeFile(image, readDemoImage("sketch"))
      const linked = join(folder, "linked.png")
      yield* fs.link(image, linked)
      const symlinked = join(folder, "symlinked.png")
      yield* fs.symlink(join(folder, "secret.png"), symlinked)

      assert.include(yield* refusalOf(secret), "isn't a PNG, JPEG, GIF or WebP image")
      assert.include(yield* refusalOf(linked), "isn't a regular file")
      assert.include(yield* refusalOf(symlinked), "is a link")
      assert.include(yield* refusalOf(folder), "isn't a regular file")
      assert.include(yield* refusalOf(basename(image)), "isn't an absolute path")
      assert.include(yield* refusalOf("//host/share/a.png"), "isn't an absolute path")
      assert.include(yield* refusalOf("\\\\host\\share\\a.png"), "isn't an absolute path")
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )

  it.effect("counts the size limit over all the images", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const folder = yield* fs.makeTempDirectoryScoped()
      const image = join(folder, "image.png")
      yield* fs.writeFile(image, readDemoImage("sketch"))
      const large = join(folder, "large.png")
      yield* fs.writeFile(large, readDemoImage("sketch"))
      yield* fs.truncate(large, MAX_IMAGE_BYTES)

      assert.lengthOf(yield* readImageFiles([large]), 1)
      assert.include(yield* refusalOf(image, large), "at most 8 MiB")
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )
})
