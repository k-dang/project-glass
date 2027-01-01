import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    CREATE INDEX thread_turn_part_open_question ON thread_turn_part (turn_id)
    WHERE json_extract(part, '$.async') = 1 AND json_extract(part, '$.status') = 'waiting'
  `
})
