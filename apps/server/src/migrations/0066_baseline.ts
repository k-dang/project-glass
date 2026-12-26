import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE activity (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      login TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE agent_reviews (
      owner TEXT NOT NULL COLLATE NOCASE,
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      base TEXT NOT NULL,
      head TEXT NOT NULL,
      written_at TEXT NOT NULL,
      markdown TEXT NOT NULL,
      thread_id TEXT,
      hotspots TEXT NOT NULL DEFAULT '[]',
      low_attention TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (owner, repo, number)
    )
  `

  yield* sql`
    CREATE TABLE event (
      id INTEGER PRIMARY KEY,
      source TEXT NOT NULL,
      subject TEXT NOT NULL,
      once TEXT,
      payload TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE feedback_note (
      owner TEXT NOT NULL,
      id TEXT NOT NULL,
      note TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    )
  `

  yield* sql`
    CREATE TABLE global_chat (
      id TEXT PRIMARY KEY,
      model TEXT,
      effort TEXT,
      singleton INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK (singleton = 1)
    )
  `

  yield* sql`
    CREATE TABLE global_chat_session (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      turn_seen_at TEXT
    )
  `

  yield* sql`
    CREATE TABLE issue (
      lead_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      standing TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      pull_requests TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (lead_id, number)
    )
  `

  yield* sql`
    CREATE TABLE lead (
      thread_id TEXT PRIMARY KEY,
      mark TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE lead_note (
      lead_id TEXT NOT NULL,
      name TEXT NOT NULL,
      text TEXT NOT NULL,
      changed_by TEXT,
      changed_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      user_length INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (lead_id, name)
    )
  `

  yield* sql`
    CREATE TABLE local_checkout (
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
    CREATE TABLE outside_agent (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_digest TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL
    )
  `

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
    CREATE TABLE queued_pull_request (
      reference_key TEXT PRIMARY KEY,
      node_id TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      summary TEXT NOT NULL,
      state TEXT NOT NULL,
      opened_at TEXT,
      missing INTEGER NOT NULL DEFAULT 0,
      base TEXT,
      head TEXT
    )
  `

  yield* sql`
    CREATE TABLE saved_place (
      area TEXT PRIMARY KEY,
      destination TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE started_agent_review (
      started_by TEXT NOT NULL,
      owner TEXT NOT NULL COLLATE NOCASE,
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      asked_with TEXT,
      started_at TEXT NOT NULL,
      PRIMARY KEY (started_by, owner, repo, number)
    )
  `

  yield* sql`
    CREATE TABLE started_thread (
      started_by TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      asked_with TEXT,
      started_at TEXT NOT NULL,
      PRIMARY KEY (started_by, thread_id)
    )
  `

  yield* sql`
    CREATE TABLE subscription (
      id TEXT PRIMARY KEY,
      subscriber TEXT NOT NULL,
      source TEXT NOT NULL,
      subject TEXT NOT NULL,
      subject_key TEXT NOT NULL,
      kinds TEXT NOT NULL,
      note TEXT NOT NULL,
      delivered_through INTEGER NOT NULL,
      updates_in_a_row INTEGER NOT NULL DEFAULT 0,
      after_message TEXT,
      due_after TEXT,
      created_at TEXT NOT NULL,
      CHECK ((source = 'clock') = (due_after IS NOT NULL))
    )
  `

  yield* sql`
    CREATE TABLE thread (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner TEXT COLLATE NOCASE,
      repo TEXT COLLATE NOCASE,
      base_branch TEXT,
      harness TEXT NOT NULL,
      folder TEXT NOT NULL,
      created_at TEXT NOT NULL,
      model TEXT,
      effort TEXT,
      permission_mode TEXT,
      sandbox_provider TEXT,
      sandbox TEXT,
      journal_saved INTEGER NOT NULL DEFAULT 0,
      review_brief TEXT,
      local_skills INTEGER NOT NULL DEFAULT 0,
      turn_seen_at TEXT,
      journal_host TEXT,
      branch TEXT,
      kept_going_at TEXT,
      reviewed_revision TEXT,
      started_by TEXT,
      removing INTEGER NOT NULL DEFAULT 0,
      branch_naming TEXT NOT NULL DEFAULT '{"_tag":"Named"}',
      issue INTEGER,
      head TEXT,
      changed INTEGER NOT NULL DEFAULT 0,
      settled_at TEXT,
      visited_branches TEXT NOT NULL DEFAULT '[]',
      repository_path TEXT,
      users_folder INTEGER NOT NULL DEFAULT 0
    )
  `

  yield* sql`
    CREATE TABLE thread_cleanup (
      thread_id TEXT PRIMARY KEY NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE thread_picture (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      png BLOB NOT NULL
    )
  `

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
      PRIMARY KEY (thread_id, owner, repo, number)
    )
  `

  yield* sql`
    CREATE TABLE thread_queued_message (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      message TEXT NOT NULL,
      images TEXT NOT NULL,
      context TEXT,
      feedback TEXT NOT NULL DEFAULT '[]'
    )
  `

  yield* sql`
    CREATE TABLE thread_report (
      thread_id TEXT PRIMARY KEY,
      report TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE thread_to_do (
      thread_id TEXT NOT NULL,
      to_do_id INTEGER NOT NULL,
      linked_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, to_do_id)
    )
  `

  yield* sql`
    CREATE TABLE thread_turn (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      message TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      phase TEXT CHECK (phase IN ('sent', 'delivered', 'stopping')),
      ended TEXT,
      images TEXT NOT NULL DEFAULT '[]',
      context TEXT,
      feedback TEXT NOT NULL DEFAULT '[]',
      redelivers INTEGER NOT NULL DEFAULT 0,
      unprompted INTEGER NOT NULL DEFAULT 0,
      host_ended INTEGER NOT NULL DEFAULT 0,
      CHECK ((phase IS NULL) = (ended IS NOT NULL))
    )
  `

  yield* sql`
    CREATE TABLE thread_turn_part (
      turn_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      part TEXT NOT NULL,
      PRIMARY KEY (turn_id, position)
    )
  `

  yield* sql`
    CREATE TABLE thread_unsent_message (
      thread_id TEXT PRIMARY KEY,
      message TEXT NOT NULL,
      images TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE to_do (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      notes TEXT NOT NULL,
      completed_at TEXT
    )
  `

  yield* sql`
    CREATE TABLE to_do_image (
      id INTEGER PRIMARY KEY,
      to_do_id INTEGER NOT NULL,
      file_name TEXT NOT NULL UNIQUE,
      media_type TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE tours (
      owner TEXT NOT NULL COLLATE NOCASE,
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      base TEXT NOT NULL,
      head TEXT NOT NULL,
      written_at TEXT NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (owner, repo, number)
    )
  `

  yield* sql`
    CREATE TABLE visualization (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      html TEXT NOT NULL
    )
  `

  yield* sql`
    CREATE TABLE worktree_setup (
      thread_id TEXT PRIMARY KEY,
      run TEXT
    )
  `

  yield* sql`CREATE INDEX activity_login_id ON activity(lower(login), id)`
  yield* sql`
    CREATE INDEX activity_login_pr
    ON activity(lower(login), json_extract(payload, '$.pullRequest.ref'))
  `
  yield* sql`CREATE INDEX activity_login_kind_time ON activity(lower(login), kind, occurred_at)`
  yield* sql`CREATE INDEX event_subject ON event (source, subject, id)`
  yield* sql`CREATE UNIQUE INDEX event_once ON event (source, once) WHERE once IS NOT NULL`
  yield* sql`CREATE INDEX event_occurred_at ON event (occurred_at)`
  yield* sql`
    CREATE UNIQUE INDEX global_chat_session_current
    ON global_chat_session ((ended_at IS NULL)) WHERE ended_at IS NULL
  `
  yield* sql`
    CREATE UNIQUE INDEX subscription_subject
    ON subscription (subscriber, source, subject_key)
  `
  yield* sql`CREATE INDEX thread_picture_thread ON thread_picture (thread_id)`
  yield* sql`
    CREATE INDEX thread_queued_message_by_thread
    ON thread_queued_message (thread_id, position)
  `
  yield* sql`CREATE INDEX thread_turn_by_thread ON thread_turn (thread_id)`
  yield* sql`
    CREATE UNIQUE INDEX thread_turn_one_unfinished
    ON thread_turn (thread_id) WHERE ended IS NULL
  `
  yield* sql`CREATE INDEX to_do_image_to_do_id ON to_do_image (to_do_id)`
  yield* sql`CREATE INDEX visualization_thread ON visualization (thread_id)`
})
