import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    CREATE TABLE queued_by_node_id (
      node_id TEXT PRIMARY KEY NOT NULL,
      queued_at TEXT NOT NULL,
      summary TEXT NOT NULL,
      state TEXT NOT NULL,
      opened_at TEXT,
      missing INTEGER NOT NULL DEFAULT 0,
      base TEXT,
      head TEXT
    )
  `
  yield* sql`
    INSERT OR IGNORE INTO queued_by_node_id
    SELECT node_id, queued_at, summary, state, opened_at, missing, base, head
    FROM queued_pull_request ORDER BY queued_at, reference_key
  `
  yield* sql`DROP TABLE queued_pull_request`
  yield* sql`ALTER TABLE queued_by_node_id RENAME TO queued_pull_request`
})
