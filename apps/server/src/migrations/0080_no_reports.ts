import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DROP TABLE thread_report`
  yield* sql`DROP TABLE thread_picture`
  yield* sql`ALTER TABLE thread DROP COLUMN head`
})
