import { DateTime, Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const now = DateTime.formatIso(yield* DateTime.now)

  yield* sql`
    CREATE TABLE lead_note (
      lead_id TEXT NOT NULL,
      name TEXT NOT NULL,
      text TEXT NOT NULL,
      changed_by TEXT,
      changed_at TEXT NOT NULL,
      PRIMARY KEY (lead_id, name)
    )
  `
  yield* sql`
    INSERT INTO lead_note (lead_id, name, text, changed_by, changed_at)
    SELECT thread_id, 'Mandate', mandate, NULL, ${now} FROM lead
    UNION ALL
    SELECT thread_id, 'Rules', '', NULL, ${now} FROM lead
  `
  yield* sql`ALTER TABLE lead DROP COLUMN mandate`
})
