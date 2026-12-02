import { MAX_NOTE_CHARS, Note } from "@glass/contracts"
import { Context, Effect, Option, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { LeadNotes, MAX_NOTES } from "../LeadNotes"
import { acting, explained, GlassToolFailure, readOnly } from "./glassTools"
import { callingThreadId } from "./McpCredentials"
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
    "Lists your Lead's Notes: text files Glass keeps for a Lead, which the Lead and the Threads it started read and write, each with its size, its version, and who last changed it, a Thread's id or null for the user. The Mandate, the user's statement of what the Lead covers, and the Rules, the standing rules for the Threads the Lead starts, come first. A Lead lists its own Notes, and a Thread a Lead started lists that Lead's.",
  success: Schema.Struct({ notes: Schema.Array(NoteSummary) }),
  failure: GlassToolFailure,
}).annotateMerge(reads)

const ReadNote = Tool.make("read_note", {
  description:
    "Reads one of your Lead's Notes whole, with its version and who last changed it and when.",
  parameters: Schema.Struct({ name: noteName }),
  success: Note,
  failure: GlassToolFailure,
}).annotateMerge(reads)

const WriteNote = Tool.make("write_note", {
  description: `Writes one of your Lead's Notes, replacing all of its text, or adds a Note under a new name. Pass the version read_note gave you with the text you changed: if anyone changed the Note since, Glass refuses the write, so read it again and write your change into its new text. Glass keeps no earlier text, so to change part of a Note, read it first and write it back whole. A Note is plain text of at most ${MAX_NOTE_CHARS} characters, and a Lead keeps at most ${MAX_NOTES} Notes. The Mandate is the user's, so you can't change it. Glass gives the Rules Note to each Thread the Lead starts from then on, in its first message.`,
  parameters: Schema.Struct({
    name: noteName,
    text: Schema.String.annotate({ description: "The Note's whole text." }),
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

    const calling = callingThreadId.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new GlassToolFailure({
                message: "Only a Lead and the Threads it started have Notes.",
              }),
            ),
          onSome: (threadId) =>
            leadNotes.leadOf(threadId).pipe(
              Effect.map((leadId) => ({ threadId, leadId })),
              Effect.mapError(explained),
            ),
        }),
      ),
    )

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
          Effect.flatMap(({ threadId, leadId }) =>
            leadNotes
              .write(leadId, { name, text, version, writer: threadId })
              .pipe(Effect.mapError(explained)),
          ),
          Effect.map((note) => ({ note: summaryOf(note) })),
        ),
    })
  }),
)
