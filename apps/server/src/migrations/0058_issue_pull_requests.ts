import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE issue ADD COLUMN pull_requests TEXT NOT NULL DEFAULT '[]'`

  yield* sql`
    UPDATE issue SET pull_requests = (
      SELECT json_group_array(json_object('owner', owner, 'repo', repo, 'number', number))
      FROM (
        SELECT p.owner, p.repo, p.number
        FROM thread_pull_request p JOIN thread t ON t.id = p.thread_id
        WHERE t.started_by = issue.lead_id AND t.issue = issue.number
        GROUP BY p.owner, p.repo, p.number
        ORDER BY MIN(p.opened_at)
      )
    )
  `
})
