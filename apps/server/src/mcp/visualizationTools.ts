import { SHOW_VISUALIZATION_TOOL, VisualizationShown, VisualizationTitle } from "@glass/contracts"
import { Context, Effect, Match, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { PAGE_GUIDE } from "../visualizationPage"
import { ShownBy, Visualizations, VisualizationSource } from "../Visualizations"
import { GlassToolFailure, readOnly } from "./glassTools"
import { McpCaller } from "./McpCredentials"
import { forThreadsAndTheGlobalChat } from "./toolAudience"

const MAX_INLINE_CHARS = 512_000

const ShowVisualization = Tool.make(SHOW_VISUALIZATION_TOOL, {
  description:
    "Shows a finished HTML page, such as a chart, table or mockup, inline above your reply. Use it when a picture answers better than text, such as data with a trend or comparison, or when the user asks to see something. Pass exactly one of html or path. For a diagram, write a Mermaid code block in your reply instead, with node labels and group titles quoted when they contain punctuation; Glass draws it.",
  parameters: Schema.Struct({
    title: VisualizationTitle.annotate({ description: "A short name for the page." }),
    html: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_INLINE_CHARS)).annotate({
        description: `The page's HTML, starting with <!doctype html>. ${PAGE_GUIDE}`,
      }),
    ),
    path: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1)).annotate({
        description:
          "An .html file in your Thread's folder, written the way html says. Glass shows the file as it is now; call again after you change it.",
      }),
    ),
  }),
  success: VisualizationShown,
  failure: GlassToolFailure,
}).annotateMerge(readOnly.pipe(Context.merge(forThreadsAndTheGlobalChat)))

export const VisualizationTools = Toolkit.make(ShowVisualization)

const SHOWN =
  "The user sees this page above your reply. Don't mention or describe it; reply with only what it doesn't already say."

const shownByCaller = Effect.flatMap(McpCaller.current, (caller) =>
  Match.valueTags(caller, {
    Thread: ({ threadId }) => Effect.succeed(ShownBy.Thread({ threadId })),
    GlobalChat: ({ sessionId }) => Effect.succeed(ShownBy.GlobalChat({ sessionId })),
    OutsideAgent: () =>
      Effect.fail(
        new GlassToolFailure({
          message: "Glass shows Visualizations only in its own Threads and Global chat.",
        }),
      ),
  }),
)

export const VisualizationToolHandlers = VisualizationTools.toLayer(
  Effect.gen(function* () {
    const visualizations = yield* Visualizations

    return VisualizationTools.of({
      show_visualization: ({ title, html, path }) =>
        Effect.gen(function* () {
          const by = yield* shownByCaller

          const source =
            html !== undefined && path === undefined
              ? VisualizationSource.Html({ html })
              : path !== undefined && html === undefined
                ? VisualizationSource.File({ path })
                : yield* new GlassToolFailure({ message: "Pass exactly one of html or path." })

          const id = yield* visualizations
            .show(by, source)
            .pipe(Effect.mapError(({ message }) => new GlassToolFailure({ message })))

          return { visualization: { id, title }, message: SHOWN }
        }),
    })
  }),
)
