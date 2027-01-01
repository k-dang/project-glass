import { Schema } from "effect"

export const MANDATE_NOTE = "Mandate"

export const RULES_NOTE = "Rules"

export const isInstructionNote = (name: string) => name === MANDATE_NOTE || name === RULES_NOTE

export const MAX_NOTE_CHARS = 20_000

export class Note extends Schema.Class<Note>("Note")({
  name: Schema.String,
  text: Schema.String,
  changedBy: Schema.NullOr(Schema.String).annotate({
    description: "The id of the Thread that last changed it, or null when the user did.",
  }),
  changedAt: Schema.DateTimeUtcFromString,
  version: Schema.Int.annotate({
    description:
      "Goes up on each write. A Note added under a deleted one's name never repeats its versions.",
  }),
}) {}

export class NoteChanged extends Schema.TaggedError<NoteChanged>()("NoteChanged", {
  name: Schema.String,
}) {}

export class NoteRefused extends Schema.TaggedError<NoteRefused>()("NoteRefused", {
  message: Schema.String,
}) {}
