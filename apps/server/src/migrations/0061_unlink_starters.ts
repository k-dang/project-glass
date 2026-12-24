import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    DELETE FROM started_thread
    WHERE thread_id = (SELECT started_by FROM thread WHERE id = started_thread.started_by)
  `
  yield* sql`
    DELETE FROM subscription
    WHERE source = 'glass'
      AND json_extract(subject, '$._tag') = 'Thread'
      AND subject_key = (SELECT started_by FROM thread WHERE id = subscription.subscriber)
  `
})
