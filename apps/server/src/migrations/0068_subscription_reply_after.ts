import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE subscription ADD COLUMN reply_after TEXT`
  yield* sql`
    UPDATE subscription SET reply_after = created_at
    WHERE source = 'glass'
      AND json_extract(subject, '$._tag') = 'Thread'
      AND json_extract(subject, '$.threadId') IN (SELECT thread_id FROM lead)
  `
})
