import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`UPDATE swarm SET record = json_set(record, '$.plan',
    json_object('summary', json_extract(record, '$.plan'), 'assignments', json('{}')))`
  yield* sql`UPDATE swarm_message SET message = json_set(message, '$.planVersion', NULL)`
  yield* sql`ALTER TABLE swarm_delivery ADD COLUMN batch_head TEXT`
})
