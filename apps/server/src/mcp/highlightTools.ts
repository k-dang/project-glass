import { Pin, PIN_HIGHLIGHT_TOOL, Unpin, UNPIN_HIGHLIGHT_TOOL } from "@glass/contracts"
import { Context, Effect, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Highlights } from "../Highlights"
import { callingThread, explained, GlassToolFailure, readOnly } from "./glassTools"
import { forThreads } from "./toolAudience"

const PinHighlight = Tool.make(PIN_HIGHLIGHT_TOOL, {
  description:
    "Pins a file or web page to your Thread's Highlights, a list beside the chat of what the user should open. Pin the few things worth their time, such as a mockup to judge, a document of findings, a screenshot, a recording, or a preview you're running, as soon as each is ready to look at. Don't pin code, every file you touched, or your Thread's own PR, which Glass already shows. A page, a picture, or an MP4, MOV or WebM recording opens large, beside the chat. A pin isn't a Report, which makes the case for accepting your changes, or a question, which you ask. Glass opens the file as it is then, so pin it again only when the note should change; that replaces the note and moves it to the top.",
  parameters: Pin,
  success: Schema.Struct({ message: Schema.String }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly.pipe(Context.merge(forThreads)))

const UnpinHighlight = Tool.make(UNPIN_HIGHLIGHT_TOOL, {
  description:
    "Takes a pin off your Thread's Highlights, by the target you pinned. Unpin what's no longer worth opening, such as a preview you stopped, a file you deleted, or a mockup you replaced. A document you wrote stays listed under the files you wrote.",
  parameters: Unpin,
  success: Schema.Struct({ message: Schema.String }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly.pipe(Context.merge(forThreads)))

export const HighlightTools = Toolkit.make(PinHighlight, UnpinHighlight)

const notAThread = new GlassToolFailure({ message: "Only a Thread's agent pins Highlights." })

export const HighlightToolHandlers = HighlightTools.toLayer(
  Effect.gen(function* () {
    const highlights = yield* Highlights

    const threadId = callingThread(notAThread)

    return HighlightTools.of({
      pin_highlight: ({ target }) =>
        Effect.gen(function* () {
          yield* highlights.checkPin(yield* threadId, target).pipe(Effect.mapError(explained))

          return { message: "Pinned to your Thread's Highlights." }
        }),
      unpin_highlight: ({ target }) =>
        Effect.gen(function* () {
          yield* highlights.checkUnpin(yield* threadId, target).pipe(Effect.mapError(explained))

          return { message: "Taken off your Thread's Highlights." }
        }),
    })
  }),
)
