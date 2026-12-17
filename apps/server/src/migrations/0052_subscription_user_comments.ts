import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    UPDATE subscription SET kinds = json_insert(kinds, '$[#]', 'UserComment')
    WHERE source = 'github'
      AND EXISTS (SELECT 1 FROM json_each(kinds) WHERE value = 'ReviewFeedback')
  `
})
