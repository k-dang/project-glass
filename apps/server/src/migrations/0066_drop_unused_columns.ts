import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`UPDATE pull_request_job SET status = 'finished' WHERE status = 'done'`

  yield* sql`ALTER TABLE saved_place DROP COLUMN saved_at`

  // WARNING: Without revoked_at, a disconnected agent's row would let its token in again.
  yield* sql`DELETE FROM outside_agent WHERE revoked_at IS NOT NULL`
  yield* sql`ALTER TABLE outside_agent DROP COLUMN revoked_at`
  yield* sql`ALTER TABLE outside_agent DROP COLUMN issued_at`

  yield* sql`ALTER TABLE event DROP COLUMN kind`

  yield* sql`ALTER TABLE to_do DROP COLUMN created_at`
  yield* sql`ALTER TABLE to_do_image DROP COLUMN created_at`
  yield* sql`ALTER TABLE to_do_image DROP COLUMN thumbnail_type`

  yield* sql`DROP INDEX subscription_subscriber`
})
