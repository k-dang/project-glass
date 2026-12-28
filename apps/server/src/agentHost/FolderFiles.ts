import { BinaryFile, type ThreadFile, FileTooLarge, ImageFile, TextFile } from "@glass/contracts"
import { Context, Effect, FileSystem, Layer, Option } from "effect"
import { extname, isAbsolute, join, parse, relative, resolve, sep } from "node:path"
import { failure, type FilePart, type HostThreadError, type PlacedFile } from "./protocol"

export const MAX_FILE_BYTES = 10_000_000

export const MAX_PART_BYTES = 1_000_000

const imageTypes = new Map([
  [".gif", "image/gif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
])

const decoder = new TextDecoder("utf-8", { fatal: true })

const textOf = (bytes: Uint8Array) => {
  if (bytes.includes(0)) return null

  try {
    return decoder.decode(bytes)
  } catch {
    return null
  }
}

export const isInside = (root: string, path: string) => {
  const inside = relative(root, path)

  return inside !== "" && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
}

const MAX_LINKS = 40

const linkAt = (fs: FileSystem.FileSystem, path: string) =>
  fs.lstat(path).pipe(
    Effect.map(({ type }) => type === "SymbolicLink"),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
    Effect.catchReason("PlatformError", "BadResource", () => Effect.succeed(false)),
    Effect.flatMap((isLink) => (isLink ? fs.readLink(path) : Effect.succeed(undefined))),
    Effect.mapError(() => "outside" as const),
  )

const withoutLinks = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: string,
  startOf: (target: string) => { readonly base: string; readonly real: string } | undefined,
  linksLeft = MAX_LINKS,
): Effect.fn.Return<string, "outside"> {
  const target = resolve(path)
  const start = startOf(target)

  if (start === undefined || linksLeft < 0) return yield* Effect.fail("outside" as const)

  const names = relative(start.base, target).split(sep)
  let reached = start.real

  for (const [index, name] of names.entries()) {
    const parent = reached
    reached = join(parent, name)

    const link = yield* linkAt(fs, reached)

    if (link !== undefined) {
      const next = resolve(parent, link, ...names.slice(index + 1))

      return yield* withoutLinks(fs, next, startOf, linksLeft - 1)
    }
  }

  return reached
})

export const withoutLinksIn = (
  fs: FileSystem.FileSystem,
  folder: string,
  root: string,
  path: string,
) =>
  withoutLinks(fs, resolve(folder, path), (target) => {
    const base = [root, folder].find((parent) => isInside(parent, target))

    return base === undefined ? undefined : { base, real: root }
  })

const windowsRenames = (path: string) =>
  sep === "\\" && path.split(sep).some((name) => /[. ]$/.test(name))

export const withoutLinksOnDevice = (fs: FileSystem.FileSystem, path: string) =>
  withoutLinks(fs, path, (target) => {
    const base = parse(target).root

    return base.startsWith("\\\\") || windowsRenames(target) ? undefined : { base, real: base }
  })

export const fileIn = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  folder: string,
  path: string,
) {
  const root = yield* fs.realPath(folder)
  const file = yield* fs.realPath(yield* withoutLinksIn(fs, folder, root, path))

  if (!isInside(root, file)) return yield* Effect.fail("outside" as const)

  const info = yield* fs.stat(file)

  if (info.type !== "File") return yield* Effect.fail("not-a-file" as const)

  return { file, size: info.size }
})

const shown = (root: string, file: string) => relative(root, file).split(sep).join("/")

const unreadable = (path: string) => failure(`Couldn't read ${path} in the Thread's folder.`)

export class FolderFiles extends Context.Service<
  FolderFiles,
  {
    readonly existing: (
      folder: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string>, HostThreadError>
    readonly placed: (
      folder: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<PlacedFile>, HostThreadError>
    readonly read: (folder: string, path: string) => Effect.Effect<ThreadFile, HostThreadError>
    readonly readPart: (
      folder: string,
      path: string,
      start: number,
      end: number,
    ) => Effect.Effect<FilePart, HostThreadError>
  }
>()("@glass/server/agentHost/FolderFiles") {
  static readonly layer = Layer.effect(
    FolderFiles,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem

      const placed = (folder: string, paths: ReadonlyArray<string>) =>
        fs.realPath(folder).pipe(
          Effect.flatMap((root) =>
            Effect.forEach(
              paths,
              (path) =>
                fileIn(fs, folder, path).pipe(
                  Effect.map(({ file }) => ({ path: shown(root, file), found: true })),
                  Effect.orElseSucceed(() => {
                    const file = resolve(folder, path)

                    return {
                      path: isInside(folder, file) ? shown(folder, file) : path,
                      found: false,
                    }
                  }),
                ),
              { concurrency: 16 },
            ),
          ),
          failure("Couldn't look for files in the Thread's folder."),
        )

      return FolderFiles.of({
        existing: (folder, paths) =>
          Effect.map(placed(folder, paths), (found) =>
            paths.filter((_, index) => found[index]?.found === true),
          ),
        placed,
        read: (folder, path) =>
          Effect.gen(function* () {
            const { file, size } = yield* fileIn(fs, folder, path)

            if (size > MAX_FILE_BYTES) return FileTooLarge.make({})

            const bytes = yield* fs.readFile(file)
            const mediaType = imageTypes.get(extname(file).toLowerCase())

            if (mediaType !== undefined)
              return ImageFile.make({ mediaType, data: Buffer.from(bytes).toString("base64") })

            const text = textOf(bytes)

            return text === null ? BinaryFile.make({}) : TextFile.make({ text })
          }).pipe(unreadable(path)),
        readPart: (folder, path, start, end) =>
          Effect.gen(function* () {
            const { file, size } = yield* fileIn(fs, folder, path)
            const opened = yield* fs.open(file)

            const bytes = yield* opened.readAlloc(Math.min(end - start, MAX_PART_BYTES), {
              position: BigInt(start),
            })

            return {
              size: Number(size),
              data: Buffer.from(Option.getOrElse(bytes, () => new Uint8Array())).toString("base64"),
            }
          }).pipe(Effect.scoped, unreadable(path)),
      })
    }),
  )
}
