import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE issue SET standing = json_object('_tag', 'InProgress')
    WHERE json_type(standing, '$.merge') IS NOT NULL
      OR json_type(standing, '$.review') IS NOT NULL
  `
})
