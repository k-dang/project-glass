import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE subscription
    SET kinds = (
      SELECT json_group_array(value) FROM json_each(subscription.kinds)
      WHERE value <> 'ThreadWaiting'
    )
    WHERE source = 'glass' AND subscriber IN (SELECT thread_id FROM lead)
  `
})
