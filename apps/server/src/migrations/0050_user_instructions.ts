import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE lead_note ADD COLUMN user_length INTEGER NOT NULL DEFAULT 0`
  yield* sql`
    UPDATE lead_note SET user_length = length(text)
    WHERE name IN ('Mandate', 'Rules') AND changed_by IS NULL
  `
})
