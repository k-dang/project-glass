import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE thread_pull_request DROP COLUMN subscribed`
  yield* sql`ALTER TABLE thread DROP COLUMN subscribed_through`
})
