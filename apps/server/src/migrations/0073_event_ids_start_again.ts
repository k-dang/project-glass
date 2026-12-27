import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    UPDATE subscription SET delivered_through = 0
    WHERE delivered_through > (SELECT COALESCE(MAX(id), 0) FROM event)
  `
})
