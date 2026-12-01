import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    ALTER TABLE thread_turn ADD COLUMN phase TEXT
    CHECK (phase IN ('sent', 'delivered', 'stopping'))
  `
  yield* sql`ALTER TABLE thread_turn ADD COLUMN redelivers INTEGER NOT NULL DEFAULT 0`
  yield* sql`
    UPDATE thread_turn SET redelivers = 1
    WHERE json_extract(context, '$._tag') = 'Update'
      AND thread_id IN (SELECT id FROM global_chat_session)
  `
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
    UPDATE thread_turn
    SET phase = CASE WHEN redelivers = 1 AND retries_delivery = 0 THEN 'stopping' ELSE 'delivered' END
    WHERE ended IS NULL
  `
  yield* sql`ALTER TABLE thread_turn DROP COLUMN retries_delivery`
  yield* sql`ALTER TABLE thread DROP COLUMN journal_turn`
  yield* sql`
    CREATE UNIQUE INDEX thread_turn_one_unfinished ON thread_turn (thread_id) WHERE ended IS NULL
  `
})
