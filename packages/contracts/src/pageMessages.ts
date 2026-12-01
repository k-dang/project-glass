import { PagePart } from "./feedbackNote"
import { Schema } from "effect"

export const PageRect = Schema.Struct({
  top: Schema.Number,
  left: Schema.Number,
  bottom: Schema.Number,
  right: Schema.Number,
})

export type PageRect = typeof PageRect.Type

export const PageEditor = Schema.Union([
  Schema.Struct({ type: Schema.Literal("drafting"), pick: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("editing"), id: Schema.String }),
])

export type PageEditor = typeof PageEditor.Type

export const PageEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ready") }),
  Schema.Struct({
    type: Schema.Literal("part"),
    pick: Schema.Number,
    part: PagePart,
    rect: PageRect,
  }),
  Schema.Struct({ type: Schema.Literal("open"), id: Schema.String, rect: PageRect }),
  Schema.Struct({ type: Schema.Literal("rect"), of: PageEditor, rect: PageRect }),
  Schema.Struct({ type: Schema.Literal("escape") }),
])

export type PageEvent = typeof PageEvent.Type

export type PageMode = { readonly type: "reading" } | { readonly type: "picking" } | PageEditor

export interface PageState {
  readonly notes: ReadonlyArray<{ readonly id: string; readonly part: PagePart }>
  readonly mode: PageMode
}
