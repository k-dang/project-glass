import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE subscription ADD COLUMN until_reply INTEGER NOT NULL DEFAULT 0`
  yield* sql`
    UPDATE subscription SET until_reply = 1
    WHERE source = 'glass'
      AND json_extract(subject, '$._tag') = 'Thread'
      AND json_extract(subject, '$.threadId') IN (SELECT thread_id FROM lead)
  `
})
