import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE thread_turn ADD COLUMN report_read INTEGER`
  yield* sql`CREATE INDEX thread_turn_unread_report ON thread_turn (thread_id) WHERE report_read = 0`
})
