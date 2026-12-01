import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE issue (
      lead_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      standing TEXT NOT NULL,
      needs TEXT,
      changed_at TEXT NOT NULL,
      PRIMARY KEY (lead_id, number)
    )
  `
  yield* sql`ALTER TABLE thread ADD COLUMN issue INTEGER`
})
