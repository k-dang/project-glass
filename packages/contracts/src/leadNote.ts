import { Schema } from "effect"

export const MANDATE_NOTE = "Mandate"

export const RULES_NOTE = "Rules"

export const MAX_NOTE_CHARS = 20_000

export class Note extends Schema.Class<Note>("Note")({
  name: Schema.String,
  text: Schema.String,
  changedBy: Schema.NullOr(Schema.String).annotate({
    description: "The id of the Thread that last changed it, or null when the user did.",
  }),
  changedAt: Schema.DateTimeUtcFromString,
}) {}

export class NoteRefused extends Schema.TaggedError<NoteRefused>()("NoteRefused", {
  message: Schema.String,
}) {}
