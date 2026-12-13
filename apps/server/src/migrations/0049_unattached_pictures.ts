import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    DELETE FROM thread_picture
    WHERE id NOT IN (
      SELECT side.value
      FROM thread_report, json_each(thread_report.report, '$.checked') AS claim,
        json_each(json_array(claim.value ->> 'before', claim.value ->> 'after')) AS side
      WHERE side.value IS NOT NULL
    )
  `
})
