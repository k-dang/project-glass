import { mentionLink } from "@glass/contracts"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/sql"

const ReplyNote = Schema.Struct({
  _tag: Schema.Literal("ReplyNote"),
  excerpt: Schema.String,
  text: Schema.String,
})

const isReplyNote = Schema.is(ReplyNote)

const notesIn = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
)

const lettersOf = (text: string) => text.replaceAll(/[^\p{L}\p{N}]+/gu, "")

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const quoting = Effect.fnUntraced(function* (
    threadId: string,
    before: number | null,
    message: string,
    notes: ReadonlyArray<typeof ReplyNote.Type>,
  ) {
    const replies = yield* sql<{ readonly turnId: string; readonly text: string }>`
      SELECT t.id AS turnId, json_extract(p.part, '$.text') AS text
      FROM thread_turn t JOIN thread_turn_part p ON p.turn_id = t.id
      WHERE t.thread_id = ${threadId} AND (${before} IS NULL OR t.rowid < ${before})
        AND json_extract(p.part, '$._tag') = 'Text'
      ORDER BY t.rowid DESC, p.position DESC
    `

    const quotes = notes.map(({ excerpt, text }) =>
      mentionLink({
        kind: "quote",
        threadId,
        rowTurnId:
          replies.find((reply) => lettersOf(reply.text).includes(lettersOf(excerpt)))?.turnId ?? "",
        before: "",
        text: excerpt,
        after: "",
        comment: text,
      }),
    )

    return [message, ...quotes].filter((piece) => piece !== "").join("\n")
  })

  for (const table of ["thread_turn", "thread_queued_message"]) {
    const rows = yield* sql<{
      readonly id: string
      readonly threadId: string
      readonly position: number
      readonly message: string
      readonly feedback: string
    }>`
      SELECT id, thread_id AS threadId, rowid AS position, message, feedback
      FROM ${sql(table)} WHERE feedback LIKE '%"ReplyNote"%'
    `

    for (const { id, threadId, position, message, feedback } of rows) {
      const notes = yield* notesIn(feedback)

      const quoted = yield* quoting(
        threadId,
        table === "thread_turn" ? position : null,
        message,
        notes.filter(isReplyNote),
      )

      const kept = JSON.stringify(notes.filter((note) => !isReplyNote(note)))
      yield* sql`UPDATE ${sql(table)} SET message = ${quoted}, feedback = ${kept} WHERE id = ${id}`
    }
  }

  const attached = yield* sql<{ readonly owner: string; readonly note: string }>`
    SELECT owner, note FROM feedback_note
    WHERE json_extract(note, '$._tag') = 'ReplyNote' ORDER BY rowid
  `

  const decodeNote = Schema.decodeUnknownEffect(Schema.fromJsonString(ReplyNote))

  for (const { owner, note } of attached) {
    const threadId = owner.replace(/^thread:/, "")

    const [unsent] = yield* sql<{ readonly message: string }>`
      SELECT message FROM thread_unsent_message WHERE thread_id = ${threadId}
    `

    const message = yield* quoting(threadId, null, unsent?.message ?? "", [yield* decodeNote(note)])

    yield* sql`
      INSERT INTO thread_unsent_message (thread_id, message, images)
      VALUES (${threadId}, ${message}, '[]')
      ON CONFLICT (thread_id) DO UPDATE SET message = excluded.message
    `
  }

  yield* sql`DELETE FROM feedback_note WHERE json_extract(note, '$._tag') = 'ReplyNote'`
})
