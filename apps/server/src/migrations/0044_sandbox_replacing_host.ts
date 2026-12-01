import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE thread SET sandbox = json_set(sandbox, '$.replacingHost', json('false'))
    WHERE json_extract(sandbox, '$._tag') = 'Ready'
      AND json_type(sandbox, '$.replacingHost') IS NULL
  `
})
