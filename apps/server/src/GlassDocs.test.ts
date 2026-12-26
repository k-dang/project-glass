import { NodeFileSystem } from "@effect/platform-node"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Layer } from "effect"
import { join } from "node:path"
import { testConfig } from "../test/testConfig"
import { GlassDocs, MAX_DOC_CHARS } from "./GlassDocs"
import { ServerConfig } from "./ServerConfig"

const services = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "glass-docs-" })

    return GlassDocs.layer.pipe(
      Layer.provideMerge(testConfig({ GLASS_TOKEN: "unused", GLASS_HOME: home })),
    )
  }),
).pipe(Layer.provideMerge(NodeFileSystem.layer))

const doc = (name: string, text: string, replace = false) => ({ name, text, replace })

const refusal = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  )

it.effect("keeps a Doc under a taken name until told to replace it", () =>
  Effect.gen(function* () {
    const docs = yield* GlassDocs
    yield* docs.save(doc("slow-start", "The cache."))

    assert.include(
      yield* refusal(docs.save(doc("slow-start", "The disk."))),
      'already a Doc named "slow-start"',
    )
    assert.equal((yield* docs.read("slow-start")).text, "The cache.")

    yield* docs.save(doc("slow-start", "The disk.", true))
    assert.equal((yield* docs.read("slow-start")).text, "The disk.")
  }).pipe(Effect.provide(services)),
)

it.effect("refuses a name that isn't plain words, an empty Doc, and one over the limit", () =>
  Effect.gen(function* () {
    const docs = yield* GlassDocs

    for (const name of ["../settings", "a/b", "Slow-Start", "slow start", "", "a".repeat(101)]) {
      assert.include(yield* refusal(docs.save(doc(name, "Text."))), "lowercase words")
      assert.include(yield* refusal(docs.read(name)), "lowercase words")
    }

    assert.include(yield* refusal(docs.save(doc("empty", " \n"))), "can't be empty")
    assert.include(
      yield* refusal(docs.save(doc("long", "a".repeat(MAX_DOC_CHARS + 1)))),
      "at most 100,000 characters, and this one has 100,001",
    )
    assert.deepStrictEqual(yield* docs.list, [])
  }).pipe(Effect.provide(services)),
)

it.effect("lists the latest changed first, with the user's own edits to the folder", () =>
  Effect.gen(function* () {
    const docs = yield* GlassDocs
    const fs = yield* FileSystem.FileSystem
    const { dataDirectory } = yield* ServerConfig
    const older = yield* docs.save(doc("older", "First."))
    const newer = yield* docs.save(doc("newer", "Second."))
    const deleted = yield* docs.save(doc("deleted", "Third."))
    yield* fs.utimes(older.path, 1_000, 1_000)
    yield* fs.utimes(newer.path, 2_000, 2_000)
    yield* fs.remove(deleted.path)
    yield* fs.writeFileString(join(dataDirectory, "docs", "Picture 1.png"), "")

    assert.deepStrictEqual(
      (yield* docs.list).map(({ name, bytes }) => [name, bytes]),
      [
        ["newer", 7],
        ["older", 6],
      ],
    )
  }).pipe(Effect.provide(services)),
)
