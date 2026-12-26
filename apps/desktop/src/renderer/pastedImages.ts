import {
  ImageMediaType,
  type Image,
  type ToDoImageUpload,
  toDoThumbnailMediaType,
} from "@glass/contracts"
import { Predicate, Schema } from "effect"
import { Base64 } from "effect/encoding"

const isImageMediaType = Schema.is(ImageMediaType)

const thumbnailEdge = 320

export const maxToDoImageBytes = 32 * 1024 * 1024

const fallbackThumbnail =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

export const imageFiles = (data: DataTransfer | null) =>
  Array.from(data?.files ?? []).filter((file) => isImageMediaType(file.type))

export const readImages = async (files: Iterable<File>) => {
  const read = await Promise.all(
    Array.from(files, async (file): Promise<Image | null> => {
      const mediaType = file.type

      return isImageMediaType(mediaType)
        ? { mediaType, data: Base64.encode(new Uint8Array(await file.arrayBuffer())) }
        : null
    }),
  )

  return read.filter(Predicate.isNotNull)
}

const thumbnailOf = async (file: File) => {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, thumbnailEdge / Math.max(bitmap.width, bitmap.height, 1))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d")

    if (context === null) {
      bitmap.close()

      return fallbackThumbnail
    }

    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    const url = canvas.toDataURL(toDoThumbnailMediaType)
    const data = url.slice(url.indexOf(",") + 1)

    return data === "" ? fallbackThumbnail : data
  } catch {
    return fallbackThumbnail
  }
}

export const readToDoImages = async (files: Iterable<File>) => {
  const accepted = Array.from(files).flatMap((file) => {
    const mediaType = file.type

    return isImageMediaType(mediaType) ? [{ file, mediaType }] : []
  })

  const rejected = accepted
    .filter(({ file }) => file.size > maxToDoImageBytes)
    .map(({ file }) => file.name)

  const images = await Promise.all(
    accepted
      .filter(({ file }) => file.size <= maxToDoImageBytes)
      .map(async ({ file, mediaType }) => {
        const [buffer, thumbnail] = await Promise.all([file.arrayBuffer(), thumbnailOf(file)])

        return {
          mediaType,
          data: Base64.encode(new Uint8Array(buffer)),
          thumbnail,
        } satisfies ToDoImageUpload
      }),
  )

  return { images, rejected }
}

export const imageSrc = (mediaType: string, data: string) => `data:${mediaType};base64,${data}`
