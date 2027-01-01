import { Note } from "@glass/contracts"
import { Context, Effect, Option, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { LeadNotes, NoteForAgent } from "../LeadNotes"
import { Threads } from "../Threads"
import { acting, explained, GlassToolFailure, readOnly } from "./glassTools"
import { callingUnderLead } from "./leadCaller"
import { forLeads, forThreads } from "./toolAudience"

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
    "Reads a Note with its version: userText, the part the user wrote, which only they change, then text, the part write_note replaces.",
  parameters: Schema.Struct({ name: noteName }),
  success: NoteForAgent,
  failure: GlassToolFailure,
}).annotateMerge(reads)

const WriteNote = Tool.make("write_note", {
  description:
    "Replaces the part of a Note you can edit, or adds a Note. Refused if the Note changed since the version you read. Glass keeps userText, the part the user wrote, as it is.",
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

const DeleteNote = Tool.make("delete_note", {
  description:
    "Permanently deletes one of your Notes. Delete a Note once nothing in it is still needed. Refused for the Mandate, the Rules and a Note the user last edited, or if the Note changed since the version you read.",
  parameters: Schema.Struct({
    name: noteName,
    version: Schema.Int.annotate({ description: "The version read_note gave you." }),
  }),
  success: Schema.Struct({ deleted: Schema.String }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forLeads)))

const notTheLead = new GlassToolFailure({
  message: "Only the Lead can delete its Notes, and you aren't it.",
})

export const NoteTools = Toolkit.make(ListNotes, ReadNote, WriteNote, DeleteNote)

export const NoteToolHandlers = NoteTools.toLayer(
  Effect.gen(function* () {
    const leadNotes = yield* LeadNotes

    const calling = callingUnderLead(yield* Threads)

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
      delete_note: ({ name, version }) =>
        calling.pipe(
          Effect.filterOrFail(
            ({ writer, leadId }) => writer.threadId === leadId,
            () => notTheLead,
          ),
          Effect.flatMap(({ leadId }) =>
            leadNotes
              .delete(leadId, { name, version, by: "lead" })
              .pipe(Effect.mapError(explained)),
          ),
          Effect.as({ deleted: name }),
        ),
    })
  }),
)
