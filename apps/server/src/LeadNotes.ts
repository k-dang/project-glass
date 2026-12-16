import {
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
import { WriteLock } from "./writeLock"

export const MAX_NOTES = 50

const MAX_NOTE_NAME_CHARS = 100

export const NoteForAgent = Schema.Struct({ ...Note.fields, userText: Schema.String })

const decodeForAgent = Schema.decodeUnknownEffect(Schema.Array(NoteForAgent))

const decodeNotes = Schema.decodeUnknownEffect(Schema.Array(Note))

const decodeLeads = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ leadId: Schema.String })),
)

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

const storageFailure = (cause: SqlError.SqlError | Schema.SchemaError) =>
  Effect.logWarning("Couldn't read or save a Lead's Notes", cause).pipe(
    Effect.andThen(Effect.fail(new ThreadError({ message: "Couldn't read or save the Notes." }))),
  )

const notesLock = WriteLock.keyed("LeadNotes.lead")

const underNotes = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(notesLock.held, effect)

const refuse = (message: string) => Effect.fail(new NoteRefused({ message }))

const count = (amount: number) => amount.toLocaleString("en-US")

const isInstruction = (name: string) => name === MANDATE_NOTE || name === RULES_NOTE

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

export class LeadNotes extends Context.Service<
  LeadNotes,
  {
    readonly leadOf: (threadId: string) => Effect.Effect<string, ThreadError>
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
    readonly start: (leadId: string, at: DateTime.Utc) => Effect.Effect<void, SqlError.SqlError>
    readonly forget: (leadId: string) => Effect.Effect<void, SqlError.SqlError>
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
        `.pipe(Effect.flatMap(decodeNotes), Effect.catch(storageFailure))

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
              note.changedBy === null && isInstruction(note.name)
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
            if (writer !== null && writer.threadId !== leadId && isInstruction(name))
              return yield* refuse("Only the Lead and the user can change the Mandate or Rules.")

            const [room] = yield* sql`
              SELECT n.version, substr(n.text, 1, n.user_length) AS userText,
                EXISTS (SELECT 1 FROM thread_turn t
                  WHERE t.id = ${writer?.turnId ?? null} AND t.thread_id = l.thread_id
                    AND t.ended IS NULL AND t.unprompted = 0 AND t.context IS NULL) AS direct,
                (SELECT COUNT(*) FROM lead_note WHERE lead_id = l.thread_id) AS notes
              FROM lead l
              LEFT JOIN lead_note n ON n.lead_id = l.thread_id AND n.name = ${name}
              WHERE l.thread_id = ${leadId}
            `.pipe(Effect.flatMap(decodeRoom), Effect.catch(storageFailure))

            if (room === undefined)
              return yield* new ThreadError({ message: "This Thread isn't a Lead." })

            if (room.version !== version) return yield* new NoteChanged({ name })

            if (writer !== null && isInstruction(name) && !room.direct)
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
                `A Lead keeps at most ${MAX_NOTES} Notes, and this one has ${room.notes}. Write into one of them instead.`,
              )

            return new Note({
              name,
              text: content,
              changedBy: writer?.threadId ?? null,
              changedAt: yield* DateTime.now,
              version: (room.version ?? 0) + 1,
            })
          }),
          save: (note) =>
            underNotes(insert(leadId, note).pipe(Effect.catch(storageFailure), Effect.as(note))),
          apply: (note) => underNotes(Effect.as(wrote, note)),
        })

      return LeadNotes.of({
        leadOf: (threadId) =>
          sql`
            SELECT l.thread_id AS leadId FROM thread t
            JOIN lead l ON l.thread_id = t.id OR l.thread_id = t.started_by
            WHERE t.id = ${threadId}
          `.pipe(
            Effect.flatMap(decodeLeads),
            Effect.catch(storageFailure),
            Effect.flatMap(([found]) =>
              found === undefined
                ? Effect.fail(
                    new ThreadError({
                      message:
                        "Only a Lead and the Threads it started have Notes, and this Thread is neither.",
                    }),
                  )
                : Effect.succeed(found.leadId),
            ),
          ),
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
            Effect.catch(storageFailure),
            Effect.map(([found]) => Option.fromUndefinedOr(found)),
          ),
        text: (leadId, name) =>
          notes(leadId, name).pipe(Effect.map(([found]) => found?.text ?? "")),
        write,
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
        forget: (leadId) =>
          sql`DELETE FROM lead_note WHERE lead_id = ${leadId}`.pipe(Effect.andThen(wrote)),
      })
    }),
  )
}
