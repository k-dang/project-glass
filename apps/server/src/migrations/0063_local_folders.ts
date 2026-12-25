import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE local_checkout_next (
      repository_key TEXT PRIMARY KEY,
      owner TEXT,
      repo TEXT,
      path TEXT NOT NULL,
      remote TEXT,
      git INTEGER NOT NULL,
      setup_command TEXT
    )
  `
  yield* sql`
    INSERT INTO local_checkout_next
      (repository_key, owner, repo, path, remote, git, setup_command)
    SELECT lower(owner) || '/' || lower(repo), owner, repo, path, remote, 1, setup_command
    FROM local_checkout
  `
  yield* sql`DROP TABLE local_checkout`
  yield* sql`ALTER TABLE local_checkout_next RENAME TO local_checkout`

  yield* sql`ALTER TABLE thread ADD COLUMN repository_path TEXT`
  yield* sql`ALTER TABLE thread ADD COLUMN users_folder INTEGER NOT NULL DEFAULT 0`
})
