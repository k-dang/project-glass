import { Context, DateTime, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { join } from "node:path"
import { writeDataFile } from "./dataFiles"
import { ServerConfig } from "./ServerConfig"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"

export const MAX_DOC_CHARS = 100_000

const MAX_DOC_NAME_CHARS = 100

const DOC_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/

const EXTENSION = ".md"

export class DocError extends Schema.TaggedError<DocError>()("DocError", {
  message: Schema.String,
}) {}

export const DocPlace = Schema.Struct({ name: Schema.String, path: Schema.String })

export const DocSummary = Schema.Struct({
  ...DocPlace.fields,
  bytes: Schema.Int,
  changedAt: Schema.DateTimeUtcFromString,
})

type DocPlace = typeof DocPlace.Type

type DocSummary = typeof DocSummary.Type

const docsLock = WriteLock.keyed("GlassDocs.name")

const refuse = (message: string) => Effect.fail(new DocError({ message }))

const count = (amount: number) => amount.toLocaleString("en-US")

const isDocName = (name: string) => name.length <= MAX_DOC_NAME_CHARS && DOC_NAME.test(name)

const stored = storedOr(
  () => new DocError({ message: "Couldn't read or save the Docs. Try again." }),
)

export class GlassDocs extends Context.Service<
  GlassDocs,
  {
    readonly list: Effect.Effect<ReadonlyArray<DocSummary>, DocError>
    readonly read: (name: string) => Effect.Effect<DocPlace & { readonly text: string }, DocError>
    readonly save: (doc: {
      readonly name: string
      readonly text: string
      readonly replace: boolean
    }) => Effect.Effect<DocPlace, DocError>
  }
>()("@glass/server/GlassDocs") {
  static readonly layer = Layer.effect(
    GlassDocs,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { dataDirectory } = yield* ServerConfig
      const directory = join(dataDirectory, "docs")

      const placeAt = (name: string): DocPlace => ({
        name,
        path: join(directory, `${name}${EXTENSION}`),
      })

      const placeOf = (name: string): Effect.Effect<DocPlace, DocError> =>
        isDocName(name)
          ? Effect.succeed(placeAt(name))
          : refuse(
              `A Doc's name is lowercase words joined by hyphens, up to ${MAX_DOC_NAME_CHARS} characters, such as sandbox-reconnect-causes.`,
            )

      const summaryOf = (name: string) => {
        const place = placeAt(name)

        return fs.stat(place.path).pipe(
          Effect.map(({ size, mtime }) =>
            Option.some<DocSummary>({
              ...place,
              bytes: Number(size),
              changedAt: DateTime.fromDateUnsafe(Option.getOrElse(mtime, () => new Date(0))),
            }),
          ),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
        )
      }

      const list = fs.readDirectory(directory).pipe(
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])),
        Effect.map((files) =>
          files.flatMap((file) => {
            const name = file.slice(0, -EXTENSION.length)

            return file.endsWith(EXTENSION) && isDocName(name) ? [name] : []
          }),
        ),
        Effect.flatMap((names) => Effect.forEach(names, summaryOf, { concurrency: 8 })),
        Effect.map((docs) =>
          docs
            .flatMap(Option.toArray)
            .toSorted(
              (a, b) =>
                DateTime.toEpochMillis(b.changedAt) - DateTime.toEpochMillis(a.changedAt) ||
                a.name.localeCompare(b.name),
            ),
        ),
        stored("list the Docs"),
      )

      const read = Effect.fn("GlassDocs.read")(function* (name: string) {
        const place = yield* placeOf(name)

        const text = yield* fs.readFileString(place.path).pipe(
          Effect.catchReason("PlatformError", "NotFound", () =>
            refuse(`There's no Doc named "${name}". list_glass_docs names the Docs there are.`),
          ),
          stored("read a Doc"),
        )

        return { ...place, text }
      })

      const save: GlassDocs["Service"]["save"] = ({ name, text, replace }) =>
        docsLock.step(name, {
          check: Effect.gen(function* () {
            const place = yield* placeOf(name)

            if (text.trim() === "") return yield* refuse("A Doc can't be empty.")

            if (text.length > MAX_DOC_CHARS)
              return yield* refuse(
                `A Doc holds at most ${count(MAX_DOC_CHARS)} characters, and this one has ${count(text.length)}. Keep it shorter, or split it into several Docs.`,
              )

            const taken = yield* fs.exists(place.path).pipe(stored("check for a Doc"))

            if (taken && !replace)
              return yield* refuse(
                `There's already a Doc named "${name}". Choose another name, or pass replace if this is a new version of that Doc.`,
              )

            return place
          }),
          save: (place) =>
            docsLock.held.pipe(
              Effect.andThen(writeDataFile(fs, place.path, text)),
              stored("save a Doc"),
            ),
          apply: (place) => Effect.succeed(place),
        })

      return GlassDocs.of({ list, read, save })
    }),
  )
}
