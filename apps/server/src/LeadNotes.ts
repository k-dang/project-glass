import {
  isInstructionNote,
  MANDATE_NOTE,
  MAX_NOTE_CHARS,
  Note,
  NoteChanged,
  NoteRefused,
  RULES_NOTE,
  ThreadError,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Option, Schema, Stream, SubscriptionRef } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { storedOr } from "./storedOr"
import { saidDirectlySql } from "./saidDirectlySql"
import { WriteLock } from "./writeLock"

export const MAX_NOTES = 50

const MAX_NOTE_NAME_CHARS = 100

export const NoteForAgent = Schema.Struct({ ...Note.fields, userText: Schema.String })

const decodeForAgent = Schema.decodeUnknownEffect(Schema.Array(NoteForAgent))

const decodeNotes = Schema.decodeUnknownEffect(Schema.Array(Note))

const decodeRoom = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      version: Schema.NullOr(Schema.Int),
      notes: Schema.Int,
      userText: Schema.NullOr(Schema.String),
      direct: Schema.BooleanFromBit,
    }),
  ),
)

const sameNotes = Schema.toEquivalence(Schema.Array(Note))

const stored = storedOr(() => new ThreadError({ message: "Couldn't read or save the Notes." }))

const notesLock = WriteLock.keyed("LeadNotes.lead")

const underNotes = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(notesLock.held, effect)

const refuse = (message: string) => Effect.fail(new NoteRefused({ message }))

const count = (amount: number) => amount.toLocaleString("en-US")

const refuseNote = (name: string, text: string) => {
  if (name === "" || name !== name.trim() || name.length > MAX_NOTE_NAME_CHARS)
    return refuse(
      `A Note's name is 1 to ${MAX_NOTE_NAME_CHARS} characters, with no space at either end.`,
    )

  if (name === MANDATE_NOTE && text === "") return refuse("The Mandate can't be empty.")

  if (text.length > MAX_NOTE_CHARS)
    return refuse(
      `A Note holds at most ${count(MAX_NOTE_CHARS)} characters, and this one has ${count(text.length)}. Keep it shorter, or split it into several Notes.`,
    )

  return Effect.void
}

interface NoteWrite {
  readonly name: string
  readonly text: string
  readonly version: number | null
  readonly writer: { readonly threadId: string; readonly turnId: string | null } | null
}

interface NoteDelete {
  readonly name: string
  readonly version: number
  readonly by: "user" | "lead"
}

export class LeadNotes extends Context.Service<
  LeadNotes,
  {
    readonly list: (leadId: string) => Effect.Effect<ReadonlyArray<Note>, ThreadError>
    readonly watch: (leadId: string) => Stream.Stream<ReadonlyArray<Note>, ThreadError>
    readonly read: (
      leadId: string,
      name: string,
    ) => Effect.Effect<Option.Option<typeof NoteForAgent.Type>, ThreadError>
    readonly text: (leadId: string, name: string) => Effect.Effect<string, ThreadError>
    readonly write: (
      leadId: string,
      note: NoteWrite,
    ) => Effect.Effect<Note, NoteRefused | NoteChanged | ThreadError>
    readonly delete: (
      leadId: string,
      note: NoteDelete,
    ) => Effect.Effect<void, NoteRefused | ThreadError>
    readonly start: (leadId: string, at: DateTime.Utc) => Effect.Effect<void, SqlError.SqlError>
    readonly removed: Effect.Effect<void>
  }
>()("@glass/server/LeadNotes") {
  static readonly layer = Layer.effect(
    LeadNotes,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const writes = yield* SubscriptionRef.make(0)

      const wrote = SubscriptionRef.update(writes, (written) => written + 1)

      const notes = (leadId: string, name?: string) =>
        sql`
          SELECT name, text, changed_by AS changedBy, changed_at AS changedAt, version
          FROM lead_note
          WHERE lead_id = ${leadId} ${name === undefined ? sql`` : sql`AND name = ${name}`}
          ORDER BY CASE name WHEN ${MANDATE_NOTE} THEN 0 WHEN ${RULES_NOTE} THEN 1 ELSE 2 END, name
        `.pipe(Effect.flatMap(decodeNotes), stored("read a Lead's Notes"))

      const insert = (leadId: string, note: Note) =>
        sql`
          INSERT INTO lead_note ${sql.insert({
            lead_id: leadId,
            name: note.name,
            text: note.text,
            changed_by: note.changedBy,
            changed_at: DateTime.formatIso(note.changedAt),
            version: note.version,
            user_length:
              note.changedBy === null && isInstructionNote(note.name)
                ? Array.from(note.text).length
                : 0,
          })}
          ON CONFLICT (lead_id, name) DO UPDATE SET
            text = excluded.text, changed_by = excluded.changed_by,
            changed_at = excluded.changed_at, version = excluded.version,
            user_length = CASE WHEN excluded.changed_by IS NULL THEN excluded.user_length ELSE lead_note.user_length END
        `

      const write = (leadId: string, { name, text, version, writer }: NoteWrite) =>
        notesLock.step(leadId, {
          check: Effect.gen(function* () {
            if (writer !== null && writer.threadId !== leadId && isInstructionNote(name))
              return yield* refuse("Only the Lead and the user can change the Mandate or Rules.")

            const [room] = yield* sql`
              SELECT n.version, substr(n.text, 1, n.user_length) AS userText,
                EXISTS (SELECT 1 FROM thread_turn t
                  WHERE t.id = ${writer?.turnId ?? null} AND t.thread_id = l.thread_id
                    AND t.ended IS NULL AND t.unprompted = 0
                    AND ${saidDirectlySql(sql, sql`t.context`)}) AS direct,
                (SELECT COUNT(*) FROM lead_note WHERE lead_id = l.thread_id) AS notes
              FROM lead l
              LEFT JOIN lead_note n ON n.lead_id = l.thread_id AND n.name = ${name}
              WHERE l.thread_id = ${leadId}
            `.pipe(Effect.flatMap(decodeRoom), stored("read a Note before saving it"))

            if (room === undefined)
              return yield* new ThreadError({ message: "This Thread isn't a Lead." })

            if (room.version === null && version !== null)
              return yield* refuse(
                `"${name}" was deleted after you read it. Add it as a new Note if it's still needed.`,
              )

            if (room.version !== version) return yield* new NoteChanged({ name })

            if (writer !== null && isInstructionNote(name) && !room.direct)
              return yield* refuse(
                "Only a direct user message can authorize changes to the Mandate or Rules.",
              )

            const editable = name === MANDATE_NOTE ? text.trim() : text

            const content =
              writer !== null && room.userText
                ? [room.userText, editable].filter(Boolean).join("\n")
                : editable

            yield* refuseNote(name, content)

            if (version === null && room.notes >= MAX_NOTES)
              return yield* refuse(
                `A Lead keeps at most ${MAX_NOTES} Notes, and this one has ${room.notes}. Write into one of them instead, or have the Lead delete one nothing needs.`,
              )

            const now = yield* DateTime.now

            return new Note({
              name,
              text: content,
              changedBy: writer?.threadId ?? null,
              changedAt: now,
              // WARNING: Starting at 1 would let a write or delete from a deleted Note's version land on a new Note of the same name.
              version: (room.version ?? DateTime.toEpochMillis(now)) + 1,
            })
          }),
          save: (note) =>
            underNotes(insert(leadId, note).pipe(stored("save a Note"), Effect.as(note))),
          apply: (note) => underNotes(Effect.as(wrote, note)),
        })

      const deleteNote = (leadId: string, { name, version, by }: NoteDelete) =>
        notesLock.step(leadId, {
          check: Effect.gen(function* () {
            if (isInstructionNote(name))
              return yield* refuse("The Mandate and the Rules can't be deleted.")

            const [note] = yield* notes(leadId, name)

            if (note === undefined) return yield* refuse(`There's no Note named "${name}".`)

            if (note.version !== version)
              return yield* refuse(
                `"${name}" changed after you read it. Read it again before you delete it.`,
              )

            if (by === "lead" && note.changedBy === null)
              return yield* refuse(
                `The user last edited "${name}". Ask them to delete it in Notes.`,
              )

            return note
          }),
          save: () =>
            underNotes(
              sql`DELETE FROM lead_note WHERE lead_id = ${leadId} AND name = ${name}`.pipe(
                stored("delete a Note"),
              ),
            ),
          apply: () => underNotes(wrote),
        })

      return LeadNotes.of({
        list: (leadId) => notes(leadId),
        watch: (leadId) =>
          SubscriptionRef.changes(writes).pipe(
            Stream.mapEffect(() => notes(leadId)),
            Stream.changesWith(sameNotes),
          ),
        read: (leadId, name) =>
          sql`
            SELECT name, substr(text, 1, user_length) AS userText,
              CASE WHEN user_length = 0 THEN text ELSE substr(text, user_length + 2) END AS text,
              changed_by AS changedBy, changed_at AS changedAt, version
            FROM lead_note WHERE lead_id = ${leadId} AND name = ${name}
          `.pipe(
            Effect.flatMap(decodeForAgent),
            stored("read a Note"),
            Effect.map(([found]) => Option.fromUndefinedOr(found)),
          ),
        text: (leadId, name) =>
          notes(leadId, name).pipe(Effect.map(([found]) => found?.text ?? "")),
        write,
        delete: deleteNote,
        start: (leadId, at) =>
          Effect.forEach(
            [MANDATE_NOTE, RULES_NOTE],
            (name) =>
              insert(
                leadId,
                new Note({ name, text: "", changedBy: null, changedAt: at, version: 1 }),
              ),
            { concurrency: 1, discard: true },
          ).pipe(Effect.andThen(wrote)),
        removed: wrote,
      })
    }),
  )
}
