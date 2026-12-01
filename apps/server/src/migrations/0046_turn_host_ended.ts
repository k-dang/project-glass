import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE thread_turn ADD COLUMN host_ended INTEGER NOT NULL DEFAULT 0`
  yield* sql`UPDATE thread_turn SET host_ended = 1 WHERE ended IS NOT NULL`
})
