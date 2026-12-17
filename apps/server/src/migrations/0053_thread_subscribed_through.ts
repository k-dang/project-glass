import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE thread ADD COLUMN subscribed_through TEXT`
  yield* sql`UPDATE thread SET subscribed_through = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
})
