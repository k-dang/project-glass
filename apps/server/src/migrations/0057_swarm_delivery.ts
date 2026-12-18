import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE swarm_delivery (
      id TEXT PRIMARY KEY NOT NULL,
      message_id TEXT NOT NULL REFERENCES swarm_message(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      problem TEXT,
      UNIQUE(message_id, thread_id)
    )
  `
  yield* sql`
    CREATE TRIGGER swarm_queued AFTER INSERT ON thread_queued_message BEGIN
      UPDATE swarm_delivery SET state = 'queued' WHERE id = NEW.id AND thread_id = NEW.thread_id;
    END
  `
  yield* sql`
    CREATE TRIGGER swarm_dequeued AFTER DELETE ON thread_queued_message BEGIN
      UPDATE swarm_delivery SET state = 'undelivered', problem = 'Canceled before starting.'
      WHERE id = OLD.id AND thread_id = OLD.thread_id;
    END
  `
  yield* sql`
    CREATE TRIGGER swarm_started AFTER INSERT ON thread_turn BEGIN
      UPDATE swarm_delivery SET state = 'started', problem = NULL
      WHERE id = NEW.id AND thread_id = NEW.thread_id;
    END
  `
})
