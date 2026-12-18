import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`CREATE TABLE swarm (id TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL)`
  yield* sql`
    CREATE TABLE swarm_message (
      id TEXT PRIMARY KEY NOT NULL,
      swarm_id TEXT NOT NULL REFERENCES swarm(id) ON DELETE CASCADE,
      message TEXT NOT NULL
    )
  `
  yield* sql`CREATE INDEX swarm_message_by_swarm ON swarm_message (swarm_id)`
})
