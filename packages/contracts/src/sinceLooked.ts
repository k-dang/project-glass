import { Schema } from "effect"
import { ChangedFile } from "./pullRequest"

const lookedAt = Schema.DateTimeUtcFromString

export const NeverLooked = Schema.TaggedStruct("NeverLooked", {})

export const Comparing = Schema.TaggedStruct("Comparing", { lookedAt })

export class Compared extends Schema.TaggedClass<Compared>()("Compared", {
  lookedAt,
  files: Schema.Array(ChangedFile),
  unclearPaths: Schema.Array(Schema.String),
  baseMoved: Schema.Boolean,
  lookedAtThisRevision: Schema.Boolean,
}) {}

export const CompareFailed = Schema.TaggedStruct("CompareFailed", { lookedAt })

export const SinceLooked = Schema.Union([NeverLooked, Comparing, Compared, CompareFailed])

export type SinceLooked = typeof SinceLooked.Type
