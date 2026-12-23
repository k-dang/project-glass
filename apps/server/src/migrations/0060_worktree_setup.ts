import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE local_checkout ADD COLUMN setup_command TEXT`
  yield* sql`CREATE TABLE worktree_setup (thread_id TEXT PRIMARY KEY, run TEXT)`
})
