import {
  acceptedCallInput,
  type Highlights as ThreadHighlights,
  MAX_FOUND_FILES,
  Pin,
  type PinnedHighlight,
  PIN_HIGHLIGHT_TOOL,
  isWebAddress,
  Unpin,
  UNPIN_HIGHLIGHT_TOOL,
  type ThreadError,
  type ThreadNotFound,
  type ToolCallPart,
} from "@glass/contracts"
import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { fileCreatingTools, filesCreatedBy } from "./agentHost/toolCalls"
import { warn } from "./diagnosticLog"
import { Threads } from "./Threads"
import type { PlacedFile } from "./agentHost/protocol"
import { type DoneCall, Transcripts } from "./Transcripts"

export class HighlightRefused extends Schema.TaggedError<HighlightRefused>()("HighlightRefused", {
  message: Schema.String,
}) {}

const acceptedPinOf = acceptedCallInput(PIN_HIGHLIGHT_TOOL, Pin)

const acceptedUnpinOf = acceptedCallInput(UNPIN_HIGHLIGHT_TOOL, Unpin)

const highlightingTools = [PIN_HIGHLIGHT_TOOL, UNPIN_HIGHLIGHT_TOOL, ...fileCreatingTools]

const readable = /\.(?:md|markdown|html?|png|jpe?g|gif|webp|svg)$/i

type Calls = ReadonlyArray<DoneCall>

type Placed = ReadonlyMap<string, PlacedFile>

const targetOf = (call: typeof ToolCallPart.Type) =>
  (acceptedPinOf(call) ?? acceptedUnpinOf(call))?.target

export const filesNamedIn = (calls: Calls, also: ReadonlyArray<string>) =>
  [
    ...new Set([
      ...also,
      ...calls.toReversed().flatMap(({ call }) => {
        const target = targetOf(call)

        return [
          ...(target === undefined || isWebAddress(target) ? [] : [target]),
          ...filesCreatedBy(call).filter((path) => readable.test(path)),
        ]
      }),
    ]),
  ].slice(0, MAX_FOUND_FILES)

const keyIn = (placed: Placed) => (target: string) =>
  isWebAddress(target) ? (URL.parse(target)?.href ?? target) : (placed.get(target)?.path ?? target)

export const highlightsOf = (calls: Calls, placed: Placed): ThreadHighlights => {
  const keyOf = keyIn(placed)
  const pins = new Map<string, PinnedHighlight>()
  const created = new Map<string, string>()

  for (const { turnId, call } of calls) {
    const pin = acceptedPinOf(call)
    const target = targetOf(call)

    if (target !== undefined) {
      const key = keyOf(target)

      pins.delete(key)

      if (pin !== null) pins.set(key, { ...pin, target: key, turnId })
    }

    for (const written of filesCreatedBy(call)) {
      if (placed.get(written)?.found === false) continue

      const path = keyOf(written)

      created.delete(path)
      created.set(path, turnId)

      const pinned = pins.get(path)

      if (pinned !== undefined) pins.set(path, { ...pinned, turnId })
    }
  }

  const files = [...created].flatMap(([path, turnId]) =>
    readable.test(path) && !pins.has(path) ? [{ path, turnId }] : [],
  )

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

      const placedIn = (threadId: string, paths: ReadonlyArray<string>) =>
        paths.length === 0
          ? Effect.succeed<Placed>(new Map())
          : threads.placedFiles(threadId, paths).pipe(
              Effect.timeout("3 seconds"),
              Effect.map(
                (placed): Placed => new Map(placed.map((path, at) => [paths[at] ?? "", path])),
              ),
              Effect.catch((cause) =>
                warn("Couldn't place a Thread's highlighted files", cause).pipe(
                  Effect.as<Placed>(new Map()),
                ),
              ),
            )

      const highlightsNow = (threadId: string, calls: Calls, also: ReadonlyArray<string> = []) =>
        Effect.map(placedIn(threadId, filesNamedIn(calls, also)), (placed) => ({
          placed,
          highlights: highlightsOf(calls, placed),
        }))

      return Highlights.of({
        checkPin: Effect.fn("Highlights.checkPin")(function* (threadId, target) {
          const opens = isWebAddress(target)
            ? URL.canParse(target)
            : (yield* threads.placedFiles(threadId, [target]))[0]?.found === true

          if (!opens)
            return yield* new HighlightRefused({
              message: `${target} isn't a file in your Thread's folder or a full http or https address. Save a file there first, then pin it by its path.`,
            })

          return undefined
        }),
        checkUnpin: Effect.fn("Highlights.checkUnpin")(function* (threadId, target) {
          const calls = yield* transcripts
            .watchDoneCalls(threadId, highlightingTools)
            .pipe(Stream.runHead, Effect.map(Option.getOrElse(() => [])))

          const { placed, highlights } = yield* highlightsNow(threadId, calls, [target])
          const { pinned } = highlights
          const key = keyIn(placed)(target)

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
          transcripts
            .watchDoneCalls(threadId, highlightingTools)
            .pipe(
              Stream.mapEffect((calls) =>
                Effect.map(highlightsNow(threadId, calls), ({ highlights }) => highlights),
              ),
            ),
      })
    }),
  )
}
