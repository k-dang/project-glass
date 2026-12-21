import {
  acceptedCallInput,
  type Highlights as ThreadHighlights,
  MAX_FOUND_FILES,
  Pin,
  PIN_HIGHLIGHT_TOOL,
  isWebAddress,
  Unpin,
  UNPIN_HIGHLIGHT_TOOL,
  type ThreadError,
  type ThreadNotFound,
  type ToolCallPart,
} from "@glass/contracts"
import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { posix, win32 } from "node:path"
import { fileCreatingTools, filesCreatedBy } from "./agentHost/toolCalls"
import { warn } from "./diagnosticLog"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

export class HighlightRefused extends Schema.TaggedError<HighlightRefused>()("HighlightRefused", {
  message: Schema.String,
}) {}

const acceptedPinOf = acceptedCallInput(PIN_HIGHLIGHT_TOOL, Pin)

const acceptedUnpinOf = acceptedCallInput(UNPIN_HIGHLIGHT_TOOL, Unpin)

const highlightingTools = [PIN_HIGHLIGHT_TOOL, UNPIN_HIGHLIGHT_TOOL, ...fileCreatingTools]

const readable = /\.(?:md|markdown|html?|png|jpe?g|gif|webp|svg)$/i

const pathInFolder = (folder: string, path: string) => {
  const windows = /^(?:[a-z]:|\\\\)/i.test(folder)
  const host = windows ? win32 : posix
  const file = host.resolve(folder, path)
  const inside = host.relative(folder, file)
  const shown = inside.startsWith("..") ? file : inside

  return windows ? shown.replaceAll("\\", "/") : shown
}

const targetKey = (folder: string, target: string) =>
  isWebAddress(target) ? (URL.parse(target)?.href ?? target) : pathInFolder(folder, target)

export const highlightsOf = (
  folder: string,
  calls: ReadonlyArray<typeof ToolCallPart.Type>,
): ThreadHighlights => {
  const pins = new Map<string, Pin>()
  const created = new Set<string>()

  for (const call of calls) {
    const pin = acceptedPinOf(call)
    const target = (pin ?? acceptedUnpinOf(call))?.target

    if (target !== undefined) {
      const key = targetKey(folder, target)

      pins.delete(key)

      if (pin !== null) pins.set(key, { ...pin, target: key })
    }

    for (const written of filesCreatedBy(call)) {
      const path = pathInFolder(folder, written)

      created.delete(path)
      created.add(path)
    }
  }

  const files = [...created].filter((path) => readable.test(path) && !pins.has(path))

  return {
    pinned: [...pins.values()].toReversed(),
    files: files.toReversed().slice(0, MAX_FOUND_FILES),
  }
}

export class Highlights extends Context.Service<
  Highlights,
  {
    readonly checkPin: (
      threadId: string,
      target: string,
    ) => Effect.Effect<undefined, HighlightRefused | ThreadNotFound | ThreadError>
    readonly checkUnpin: (
      threadId: string,
      target: string,
    ) => Effect.Effect<undefined, HighlightRefused | ThreadNotFound | ThreadError>
    readonly watch: (
      threadId: string,
    ) => Stream.Stream<ThreadHighlights, ThreadNotFound | ThreadError>
  }
>()("@glass/server/Highlights") {
  static readonly layer = Layer.effect(
    Highlights,
    Effect.gen(function* () {
      const threads = yield* Threads
      const transcripts = yield* Transcripts

      const stillThere = (threadId: string, files: ReadonlyArray<string>) =>
        files.length === 0
          ? Effect.succeed(files)
          : threads.existingFiles(threadId, files).pipe(
              Effect.timeout("3 seconds"),
              Effect.catch((cause) =>
                warn("Couldn't check a Thread's written files", cause).pipe(Effect.as(files)),
              ),
            )

      return Highlights.of({
        checkPin: Effect.fn("Highlights.checkPin")(function* (threadId, target) {
          const opens = isWebAddress(target)
            ? URL.canParse(target)
            : (yield* threads.existingFiles(threadId, [target])).length > 0

          if (!opens)
            return yield* new HighlightRefused({
              message: `${target} isn't a file in your Thread's folder or a full http or https address. Save a file there first, then pin it by its path.`,
            })

          return undefined
        }),
        checkUnpin: Effect.fn("Highlights.checkUnpin")(function* (threadId, target) {
          const folder = yield* threads.folderOf(threadId)

          const calls = yield* transcripts
            .watchDoneCalls(threadId, highlightingTools)
            .pipe(Stream.runHead, Effect.map(Option.getOrElse(() => [])))

          const { pinned } = highlightsOf(folder, calls)
          const key = targetKey(folder, target)

          if (!pinned.some((pin) => pin.target === key))
            return yield* new HighlightRefused({
              message: `${target} isn't pinned. ${
                pinned.length === 0
                  ? "Your Thread has no pins."
                  : `Your Thread's pins: ${pinned.map((pin) => pin.target).join(", ")}.`
              }`,
            })

          return undefined
        }),
        watch: (threadId) =>
          Stream.unwrap(
            Effect.map(threads.folderOf(threadId), (folder) =>
              transcripts.watchDoneCalls(threadId, highlightingTools).pipe(
                Stream.map((calls) => highlightsOf(folder, calls)),
                Stream.mapEffect(({ pinned, files }) =>
                  Effect.map(stillThere(threadId, files), (existing) => ({
                    pinned,
                    files: existing,
                  })),
                ),
              ),
            ),
          ),
      })
    }),
  )
}
