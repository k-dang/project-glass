import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE swarm SET record = (
      SELECT json_set(record, '$.members', json_group_array(
        json_insert(member.value, '$.since', json_extract(record, '$.createdAt')) ORDER BY member.key
      ))
      FROM json_each(record, '$.members') AS member
    )
    WHERE EXISTS (
      SELECT 1 FROM json_each(record, '$.members') WHERE json_type(value, '$.since') IS NULL
    )
  `
})
