import { THREAD_FILES_PATH, type ThreadFile, ThreadNotFound, videoTypeOf } from "@glass/contracts"
import { Effect, Match } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { extname } from "node:path"
import type { FilePart } from "./agentHost/protocol"
import { Threads } from "./Threads"

const textTypes = new Map([
  [".css", "text/css"],
  [".csv", "text/csv"],
  [".htm", "text/html"],
  [".html", "text/html"],
  [".js", "text/javascript"],
  [".json", "application/json"],
  [".md", "text/markdown"],
  [".mjs", "text/javascript"],
  [".xml", "application/xml"],
])

const typed = (status: number, contentType: string) => ({
  status,
  headers: { "content-type": contentType, "x-content-type-options": "nosniff" },
})

const respond = (status: number, contentType: string, text: string) =>
  HttpServerResponse.text(text, typed(status, contentType))

const refuse = (status: number, message: string) =>
  respond(status, "text/plain; charset=utf-8", message)

const served = (path: string, file: ThreadFile) =>
  Match.valueTags(file, {
    TextFile: ({ text }) =>
      respond(
        200,
        `${textTypes.get(extname(path).toLowerCase()) ?? "text/plain"}; charset=utf-8`,
        text,
      ),
    ImageFile: ({ mediaType, data }) =>
      HttpServerResponse.uint8Array(Buffer.from(data, "base64"), typed(200, mediaType)),
    BinaryFile: () => refuse(415, "Glass serves only text and image files from a Thread's folder."),
    FileTooLarge: () => refuse(413, "This file is too large for Glass to serve."),
  })

interface VideoRange {
  readonly mediaType: string
  readonly start: number
  readonly end: number
}

const videoRangeOf = (path: string, range: string | undefined): VideoRange | null => {
  const mediaType = videoTypeOf(path)
  const [, start, last] = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(range ?? "") ?? []

  return mediaType === undefined || start === undefined
    ? null
    : { mediaType, start: Number(start), end: last ? Number(last) + 1 : Number.MAX_SAFE_INTEGER }
}

const servedPart = ({ mediaType, start }: VideoRange, { size, data }: FilePart) => {
  const bytes = Buffer.from(data, "base64")
  const { status, headers } = typed(bytes.length === 0 ? 416 : 206, mediaType)
  const sent = bytes.length === 0 ? "*" : `${start}-${start + bytes.length - 1}`

  return HttpServerResponse.uint8Array(bytes, {
    status,
    headers: { ...headers, "cache-control": "no-store", "content-range": `bytes ${sent}/${size}` },
  })
}

const fileOf = (request: HttpServerRequest.HttpServerRequest) => {
  const { pathname } = new URL(request.url, "http://127.0.0.1")

  const [place = "", threadId = "", ...segments] = pathname
    .slice(THREAD_FILES_PATH.length + 1)
    .split("/")

  try {
    return { place, threadId, path: segments.map(decodeURIComponent).join("/") }
  } catch {
    return null
  }
}

export const ThreadFileRoutes = HttpRouter.add("GET", `${THREAD_FILES_PATH}/*`, (request) =>
  Effect.gen(function* () {
    const file = fileOf(request)

    if (file === null || file.threadId === "" || file.path === "")
      return refuse(404, "No such file.")

    const threads = yield* Threads
    const video = videoRangeOf(file.path, request.headers["range"])

    return yield* threads.placeOf(file.threadId).pipe(
      Effect.filterOrFail(
        (place) => place._tag === file.place,
        () => new ThreadNotFound({ threadId: file.threadId }),
      ),
      Effect.andThen(
        video === null
          ? Effect.map(threads.file(file.threadId, file.path), (found) => served(file.path, found))
          : Effect.map(threads.filePart(file.threadId, file.path, video.start, video.end), (part) =>
              servedPart(video, part),
            ),
      ),
      Effect.catchTags({
        ThreadNotFound: () => Effect.succeed(refuse(404, "This Thread is gone.")),
        ThreadError: ({ message }) => Effect.succeed(refuse(404, message)),
      }),
    )
  }),
)
