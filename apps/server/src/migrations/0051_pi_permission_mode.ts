import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE thread SET permission_mode = 'bypassPermissions'
    WHERE harness = 'pi' AND review_brief IS NULL
  `
})
