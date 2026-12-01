import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE subscription_next (
      id TEXT PRIMARY KEY,
      subscriber TEXT NOT NULL,
      source TEXT NOT NULL,
      subject TEXT NOT NULL,
      subject_key TEXT NOT NULL,
      kinds TEXT NOT NULL,
      note TEXT NOT NULL,
      delivered_through INTEGER NOT NULL,
      updates_in_a_row INTEGER NOT NULL DEFAULT 0,
      after_message TEXT,
      due_after TEXT,
      created_at TEXT NOT NULL,
      CHECK ((source = 'clock') = (due_after IS NOT NULL))
    )
  `
  yield* sql`
    INSERT INTO subscription_next
    SELECT id, subscriber, source, subject, subject_key, kinds, note, delivered_through,
      updates_in_a_row, after_message,
      CASE WHEN source = 'clock' THEN COALESCE(
        (
          SELECT json_extract(event.payload, '$.dueAt') FROM event
          WHERE event.source = 'clock' AND event.subject = subscription.subject_key
          ORDER BY event.id DESC LIMIT 1
        ),
        created_at
      ) END,
      created_at
    FROM subscription
  `
  yield* sql`DROP TABLE subscription`
  yield* sql`ALTER TABLE subscription_next RENAME TO subscription`
  yield* sql`CREATE INDEX subscription_subscriber ON subscription (subscriber)`
  yield* sql`
    CREATE UNIQUE INDEX subscription_subject ON subscription (subscriber, source, subject_key)
  `
})
