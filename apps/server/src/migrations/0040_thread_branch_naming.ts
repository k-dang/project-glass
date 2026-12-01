import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    ALTER TABLE thread ADD COLUMN branch_naming TEXT NOT NULL DEFAULT '{"_tag":"Named"}'
  `
})
