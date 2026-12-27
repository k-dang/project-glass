import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    DELETE FROM subscription
    WHERE subscriber IN (SELECT id FROM global_chat)
      OR json_extract(subject, '$._tag') = 'AgentReview'
  `
  yield* sql`ALTER TABLE thread_turn DROP COLUMN redelivers`
})
