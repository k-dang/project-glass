import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE global_chat_session ADD COLUMN journal_host TEXT`
  yield* sql`ALTER TABLE global_chat_session ADD COLUMN journal_saved INTEGER NOT NULL DEFAULT 0`
})
