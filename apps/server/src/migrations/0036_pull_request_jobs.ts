import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE pull_request_job (
      kind TEXT NOT NULL,
      owner TEXT NOT NULL COLLATE NOCASE,
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      status TEXT NOT NULL,
      failure TEXT,
      PRIMARY KEY (kind, owner, repo, number)
    )
  `
  yield* sql`
    INSERT INTO pull_request_job (kind, owner, repo, number, status)
    SELECT 'agent-review', owner, repo, number,
      CASE WHEN done = 1 OR included_in_started_work_update = 1 THEN 'done' ELSE 'finished' END
    FROM agent_reviews
  `
  yield* sql`
    INSERT INTO pull_request_job (kind, owner, repo, number, status)
    SELECT 'tour', owner, repo, number, 'finished' FROM tours
  `
  yield* sql`ALTER TABLE agent_reviews DROP COLUMN done`
  yield* sql`ALTER TABLE agent_reviews DROP COLUMN included_in_started_work_update`
})
