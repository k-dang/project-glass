import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE new_thread_unsent_message (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      message TEXT NOT NULL,
      images TEXT NOT NULL
    )
  `
})
