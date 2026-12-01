import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE thread_turn
    SET ended = json_object(
      'at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      'ending', json_object('_tag', 'Interrupted')
    )
    WHERE ended IS NULL AND rowid < (
      SELECT MAX(rowid) FROM thread_turn later
      WHERE later.thread_id = thread_turn.thread_id AND later.ended IS NULL
    )
  `

  yield* sql`
    CREATE TABLE thread_turn_next (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      message TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      phase TEXT CHECK (phase IN ('sent', 'delivered', 'stopping')),
      ended TEXT,
      images TEXT NOT NULL DEFAULT '[]',
      context TEXT,
      feedback TEXT NOT NULL DEFAULT '[]',
      redelivers INTEGER NOT NULL DEFAULT 0,
      unprompted INTEGER NOT NULL DEFAULT 0,
      CHECK ((phase IS NULL) = (ended IS NOT NULL))
    )
  `
  yield* sql`
    WITH turn AS (
      SELECT rowid AS position, *,
        json_extract(context, '$._tag') IS 'Update'
          AND thread_id IN (SELECT id FROM global_chat_session) AS updatesGlobalChat
      FROM thread_turn
    )
    INSERT INTO thread_turn_next (
      rowid, id, thread_id, message, sent_at, phase, ended, images, context, feedback,
      redelivers, unprompted
    )
    SELECT position, id, thread_id, message, sent_at,
      CASE
        WHEN ended IS NOT NULL THEN NULL
        WHEN updatesGlobalChat AND retries_delivery = 0 THEN 'stopping'
        ELSE 'delivered'
      END,
      ended, images, context, feedback, updatesGlobalChat, unprompted
    FROM turn
  `
  yield* sql`DROP TABLE thread_turn`
  yield* sql`ALTER TABLE thread_turn_next RENAME TO thread_turn`
  yield* sql`CREATE INDEX thread_turn_by_thread ON thread_turn (thread_id)`
  yield* sql`
    CREATE UNIQUE INDEX thread_turn_one_unfinished ON thread_turn (thread_id) WHERE ended IS NULL
  `
  yield* sql`ALTER TABLE thread DROP COLUMN journal_turn`
})
