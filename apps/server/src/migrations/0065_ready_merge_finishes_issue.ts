import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE issue SET standing = json_set(standing, '$.ready.mergeFinishesIssue', json('false'))
    WHERE json_type(standing, '$.ready') IS NOT NULL
  `
})
