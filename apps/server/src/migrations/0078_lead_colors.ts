import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE lead ADD COLUMN color TEXT NOT NULL DEFAULT 'violet'`
  yield* sql`
    UPDATE lead SET color = CASE mark
      WHEN 'anchor' THEN 'teal'
      WHEN 'flame' THEN 'orange'
      WHEN 'leaf' THEN 'emerald'
      WHEN 'mountain' THEN 'sky'
      WHEN 'rocket' THEN 'rose'
      WHEN 'gem' THEN 'indigo'
      WHEN 'bird' THEN 'amber'
      ELSE 'violet'
    END
  `
})
