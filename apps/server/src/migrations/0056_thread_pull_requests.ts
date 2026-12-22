import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE thread_pull_request (
      thread_id TEXT NOT NULL,
      owner TEXT NOT NULL COLLATE NOCASE,
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      branch TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT NOT NULL,
      opened_at TEXT NOT NULL,
      ended TEXT,
      subscribed INTEGER NOT NULL,
      PRIMARY KEY (thread_id, owner, repo, number)
    )
  `
  yield* sql`ALTER TABLE thread ADD COLUMN visited_branches TEXT NOT NULL DEFAULT '[]'`
})
