import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE thread_report (
      thread_id TEXT PRIMARY KEY,
      report TEXT NOT NULL
    )
  `
  yield* sql`
    CREATE TABLE thread_picture (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      png BLOB NOT NULL
    )
  `
  yield* sql`CREATE INDEX thread_picture_thread ON thread_picture (thread_id)`
  yield* sql`ALTER TABLE thread ADD COLUMN head TEXT`
  yield* sql`ALTER TABLE thread ADD COLUMN changed INTEGER NOT NULL DEFAULT 0`
})
