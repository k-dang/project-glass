import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    CREATE INDEX thread_turn_update ON thread_turn (thread_id)
    WHERE json_extract(context, '$._tag') = 'Update'
  `
})
