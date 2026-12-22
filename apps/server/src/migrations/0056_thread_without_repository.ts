import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  for (const column of ["owner", "repo", "base_branch"])
    yield* sql`ALTER TABLE thread ALTER COLUMN ${sql(column)} DROP NOT NULL`
})
