import { Schema } from "effect"

export const PIN_HIGHLIGHT_TOOL = "pin_highlight"

export const UNPIN_HIGHLIGHT_TOOL = "unpin_highlight"

const Words = Schema.Trimmed.check(Schema.isNonEmpty())

const Target = Words.annotate({
  description:
    "A file in your Thread's folder, by its path, or a full http or https address, such as a preview you're running or a PR.",
})

export const Pin = Schema.Struct({
  title: Words.check(Schema.isMaxLength(120)).annotate({
    description: "What it is, in a few words, such as Pricing, stacked layout.",
  }),
  note: Words.check(Schema.isMaxLength(300)).annotate({
    description:
      "Why the user should open it, or what to look at or decide there, in one short sentence.",
  }),
  target: Target,
})

export type Pin = typeof Pin.Type

export const Unpin = Schema.Struct({ target: Target })

export const isWebAddress = (target: string) => /^https?:\/\//i.test(target)

const turnId = Schema.String.annotate({ description: "The Turn that last pinned or wrote it." })

export const PinnedHighlight = Schema.Struct({ ...Pin.fields, turnId })

export type PinnedHighlight = typeof PinnedHighlight.Type

export const WrittenHighlight = Schema.Struct({ path: Schema.String, turnId })

export const Highlights = Schema.Struct({
  pinned: Schema.Array(PinnedHighlight),
  files: Schema.Array(WrittenHighlight),
})

export type Highlights = typeof Highlights.Type
