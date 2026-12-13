import { MAX_NOTE_CHARS, Note } from "@glass/contracts"
import { Context, Effect, Option, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { LeadNotes, MAX_NOTES, NoteForAgent } from "../LeadNotes"
import { acting, explained, GlassToolFailure, readOnly } from "./glassTools"
import { McpCaller } from "./McpCredentials"
import { forThreads } from "./toolAudience"

const NoteSummary = Schema.Struct({
  name: Schema.String,
  characters: Schema.Int,
  changedBy: Note.fields.changedBy,
  changedAt: Note.fields.changedAt,
  version: Note.fields.version,
})

const summaryOf = ({ name, text, changedBy, changedAt, version }: Note) => ({
  name,
  characters: text.length,
  changedBy,
  changedAt,
  version,
})

const noteName = Schema.String.annotate({ description: "The Note's name, such as Rules." })

const reads = readOnly.pipe(Context.merge(forThreads))

const ListNotes = Tool.make("list_notes", {
  description:
    "Lists your Lead's Notes: text files Glass keeps for a Lead, which the Lead and the Threads it started read and write, each with its size, its version, and who last changed it, a Thread's id or null for the user. The Mandate, the Lead's purpose and standing instructions, and the Rules, the standing rules for the Threads the Lead starts, come first. A Lead lists its own Notes, and a Thread a Lead started lists that Lead's.",
  success: Schema.Struct({ notes: Schema.Array(NoteSummary) }),
  failure: GlassToolFailure,
}).annotateMerge(reads)

const ReadNote = Tool.make("read_note", {
  description:
    "Reads a Note with its version. Read userText (protected instructions) followed by text (the editable part). Only send text back to write_note.",
  parameters: Schema.Struct({ name: noteName }),
  success: NoteForAgent,
  failure: GlassToolFailure,
}).annotateMerge(reads)

const WriteNote = Tool.make("write_note", {
  description: `Replace the editable text of a Note, or add a Note. Read it first and supply its version. After a conflict read again before retrying. Glass preserves userText automatically. Only the Lead can change Mandate or Rules in response to a direct user message. Confirm changes to the user. Rules go to each new Thread in its first message. A Note holds up to ${MAX_NOTE_CHARS} characters including userText. A Lead keeps at most ${MAX_NOTES} Notes.`,
  parameters: Schema.Struct({
    name: noteName,
    text: Schema.String.annotate({
      description: "The complete editable portion, excluding userText.",
    }),
    version: Schema.NullOr(Schema.Int).annotate({
      description:
        "The version read_note gave you with the text you changed, or null to add a new Note.",
    }),
  }),
  success: Schema.Struct({ note: NoteSummary }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreads)))

export const NoteTools = Toolkit.make(ListNotes, ReadNote, WriteNote)

export const NoteToolHandlers = NoteTools.toLayer(
  Effect.gen(function* () {
    const leadNotes = yield* LeadNotes

    const calling = Effect.gen(function* () {
      const caller = yield* McpCaller.current

      if (!Predicate.isTagged(caller, "Thread"))
        return yield* new GlassToolFailure({
          message: "Only a Lead and the Threads it started have Notes.",
        })

      const leadId = yield* leadNotes.leadOf(caller.threadId).pipe(Effect.mapError(explained))

      return { writer: caller, leadId }
    })

    return NoteTools.of({
      list_notes: () =>
        calling.pipe(
          Effect.flatMap(({ leadId }) => leadNotes.list(leadId).pipe(Effect.mapError(explained))),
          Effect.map((notes) => ({ notes: notes.map(summaryOf) })),
        ),
      read_note: ({ name }) =>
        calling.pipe(
          Effect.flatMap(({ leadId }) =>
            leadNotes.read(leadId, name).pipe(Effect.mapError(explained)),
          ),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new GlassToolFailure({
                    message: `There's no Note named "${name}". list_notes names the Notes there are.`,
                  }),
                ),
              onSome: Effect.succeed,
            }),
          ),
        ),
      write_note: ({ name, text, version }) =>
        calling.pipe(
          Effect.flatMap(({ writer, leadId }) =>
            leadNotes
              .write(leadId, { name, text, version, writer })
              .pipe(Effect.mapError(explained)),
          ),
          Effect.map((note) => ({ note: summaryOf(note) })),
        ),
    })
  }),
)
