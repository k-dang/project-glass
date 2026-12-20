import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DELETE FROM subscription WHERE subscriber IN (SELECT id FROM thread WHERE swarm_id IS NOT NULL)`
})
