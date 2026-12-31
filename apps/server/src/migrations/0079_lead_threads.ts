import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE thread ADD COLUMN question TEXT`
  yield* sql`
    UPDATE thread SET settled_at = (
      SELECT changed_at FROM issue
      WHERE lead_id = thread.started_by AND number = thread.issue
        AND json_extract(standing, '$._tag') = 'Done'
    )
    WHERE settled_at IS NULL
  `
  yield* sql`DROP TABLE issue`
  yield* sql`ALTER TABLE thread DROP COLUMN issue`
})
