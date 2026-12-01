import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE lead (
      thread_id TEXT PRIMARY KEY,
      mark TEXT NOT NULL,
      mandate TEXT NOT NULL
    )
  `
  yield* sql`ALTER TABLE thread ADD COLUMN started_by TEXT`
})
