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

const decodeNotes = Schema.decodeUnknownEffect(Schema.Array(Note))

const decodeLeads = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ leadId: Schema.String })),
)

const decodeRoom = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      isLead: Schema.BooleanFromBit,
      version: Schema.NullOr(Schema.Int),
      notes: Schema.Int,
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

const refuseNote = (name: string, text: string, writer: string | null) => {
  if (name === "" || name !== name.trim() || name.length > MAX_NOTE_NAME_CHARS)
    return refuse(
      `A Note's name is 1 to ${MAX_NOTE_NAME_CHARS} characters, with no space at either end.`,
    )

  if (name === MANDATE_NOTE && writer !== null)
    return refuse(
      "The Mandate is the user's: you can read it but not change it. Ask the user if it should change.",
    )

  if (name === MANDATE_NOTE && text.trim() === "") return refuse("The Mandate can't be empty.")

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
  readonly writer: string | null
}

export class LeadNotes extends Context.Service<
  LeadNotes,
  {
    readonly leadOf: (threadId: string) => Effect.Effect<string, ThreadError>
    readonly list: (leadId: string) => Effect.Effect<ReadonlyArray<Note>, ThreadError>
    readonly watch: (leadId: string) => Stream.Stream<ReadonlyArray<Note>, ThreadError>
    readonly read: (leadId: string, name: string) => Effect.Effect<Option.Option<Note>, ThreadError>
    readonly text: (leadId: string, name: string) => Effect.Effect<string, ThreadError>
    readonly write: (
      leadId: string,
      note: NoteWrite,
    ) => Effect.Effect<Note, NoteRefused | NoteChanged | ThreadError>
    readonly start: (
      leadId: string,
      mandate: string,
      at: DateTime.Utc,
    ) => Effect.Effect<void, SqlError.SqlError>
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
          })}
          ON CONFLICT (lead_id, name) DO UPDATE SET
            text = excluded.text, changed_by = excluded.changed_by,
            changed_at = excluded.changed_at, version = excluded.version
        `

      const write = (leadId: string, { name, text, version, writer }: NoteWrite) =>
        notesLock.step(leadId, {
          check: Effect.gen(function* () {
            yield* refuseNote(name, text, writer)

            const [room] = yield* sql`
              SELECT EXISTS (SELECT 1 FROM lead WHERE thread_id = ${leadId}) AS isLead,
                (SELECT version FROM lead_note WHERE lead_id = ${leadId} AND name = ${name}) AS version,
                (SELECT COUNT(*) FROM lead_note WHERE lead_id = ${leadId}) AS notes
            `.pipe(Effect.flatMap(decodeRoom), Effect.catch(storageFailure))

            if (room === undefined || !room.isLead)
              return yield* new ThreadError({ message: "This Thread isn't a Lead." })

            if (room.version !== version) return yield* new NoteChanged({ name })

            if (version === null && room.notes >= MAX_NOTES)
              return yield* refuse(
                `A Lead keeps at most ${MAX_NOTES} Notes, and this one has ${room.notes}. Write into one of them instead.`,
              )

            return new Note({
              name,
              text: name === MANDATE_NOTE ? text.trim() : text,
              changedBy: writer,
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
          notes(leadId, name).pipe(Effect.map(([found]) => Option.fromUndefinedOr(found))),
        text: (leadId, name) =>
          notes(leadId, name).pipe(Effect.map(([found]) => found?.text ?? "")),
        write,
        start: (leadId, mandate, at) =>
          Effect.forEach(
            [
              new Note({
                name: MANDATE_NOTE,
                text: mandate,
                changedBy: null,
                changedAt: at,
                version: 1,
              }),
              new Note({ name: RULES_NOTE, text: "", changedBy: null, changedAt: at, version: 1 }),
            ],
            (note) => insert(leadId, note),
            { discard: true },
          ).pipe(Effect.andThen(wrote)),
        forget: (leadId) =>
          sql`DELETE FROM lead_note WHERE lead_id = ${leadId}`.pipe(Effect.andThen(wrote)),
      })
    }),
  )
}
