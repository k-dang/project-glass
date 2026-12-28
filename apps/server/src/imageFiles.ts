import { type Image, type ImageMediaType, ThreadError } from "@glass/contracts"
import { Effect, FileSystem, Option } from "effect"
import { basename, dirname, isAbsolute, join } from "node:path"
import { withoutLinksOnDevice } from "./agentHost/FolderFiles"

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024

export const imageTypeOf = (bytes: Uint8Array): ImageMediaType | null => {
  const header = Buffer.from(bytes.subarray(0, 12)).toString("latin1")

  if (header.startsWith("\x89PNG\r\n\x1a\n")) return "image/png"

  if (header.startsWith("\xff\xd8\xff")) return "image/jpeg"

  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "image/gif"

  if (header.startsWith("RIFF") && header.endsWith("WEBP")) return "image/webp"

  return null
}

const isNetworkPath = (path: string) => /^[\\/]{2}/.test(path)

const refuse = (message: string) => new ThreadError({ message: `${message} Nothing was sent.` })

export const readImageFiles = Effect.fn("readImageFiles")(function* (paths: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const images: Array<Image> = []
  let total = 0

  for (const path of paths) {
    if (path.split(/[\\/]/).includes(".."))
      return yield* refuse(`${path} contains "..". Give the image's path without it.`)

    if (!isAbsolute(path) || isNetworkPath(path))
      return yield* refuse(`${path} isn't an absolute path to a file on this device.`)

    const unreadable = () => refuse(`Glass couldn't read ${path}.`)

    const folder = yield* withoutLinksOnDevice(fs, dirname(path)).pipe(
      Effect.mapError(() =>
        refuse(
          `${path} leads through a link to a network host, or through a folder Glass couldn't follow.`,
        ),
      ),
    )

    const file = join(folder, basename(path))
    const isSymlink = yield* fs.readLink(file).pipe(Effect.isSuccess)

    if (isSymlink) return yield* refuse(`${path} is a link. Attach the file itself.`)

    const { type, nlink, size } = yield* fs.stat(file).pipe(Effect.mapError(unreadable))

    if (type !== "File" || Option.exists(nlink, (links) => links > 1n))
      return yield* refuse(`${path} isn't a regular file with a single link.`)

    total += Number(size)

    if (total > MAX_IMAGE_BYTES) return yield* refuse("Attach at most 8 MiB of images per message.")

    const bytes = yield* fs.readFile(file).pipe(Effect.mapError(unreadable))
    const mediaType = imageTypeOf(bytes)

    if (mediaType === null) return yield* refuse(`${path} isn't a PNG, JPEG, GIF or WebP image.`)

    images.push({ mediaType, data: Buffer.from(bytes).toString("base64") })
  }

  return images
})
