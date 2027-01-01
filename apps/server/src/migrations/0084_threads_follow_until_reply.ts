import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    UPDATE subscription SET
      reply_after = COALESCE(reply_after, created_at),
      kinds = '["ThreadFinished","ThreadFailed","ThreadAsked","ThreadWaiting"]'
    WHERE source = 'glass'
      AND json_extract(subject, '$._tag') = 'Thread'
      AND subscriber NOT IN (SELECT thread_id FROM lead)
  `
})
