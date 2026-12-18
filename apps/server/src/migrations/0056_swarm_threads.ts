import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE thread ADD COLUMN swarm_id TEXT REFERENCES swarm(id)`
  yield* sql`CREATE INDEX swarm_threads ON thread(swarm_id) WHERE swarm_id IS NOT NULL`
})
