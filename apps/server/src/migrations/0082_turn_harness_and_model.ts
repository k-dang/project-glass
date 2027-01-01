import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE thread_turn ADD COLUMN harness TEXT`
  yield* sql`ALTER TABLE thread_turn ADD COLUMN model TEXT`
  yield* sql`
    UPDATE thread_turn SET harness = COALESCE(
      (SELECT harness FROM thread WHERE id = thread_turn.thread_id),
      'pi'
    )
  `
})
