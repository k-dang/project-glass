import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE lead_thread (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL,
      name TEXT NOT NULL,
      unstarted TEXT NOT NULL,
      standing TEXT NOT NULL,
      changed_at TEXT NOT NULL
    )
  `
  yield* sql`DROP TABLE issue`
  yield* sql`ALTER TABLE thread DROP COLUMN issue`
})
