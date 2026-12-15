import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { EventLog } from "../src/EventLog"
import { migrationLoader } from "../src/Migrations"
import { Subscriptions } from "../src/Subscriptions"
import { Transcripts } from "../src/Transcripts"

export const databaseWithAThread = Effect.gen(function* () {
  const database = yield* Layer.build(
    SqliteMigrator.layer({ loader: migrationLoader }).pipe(
      Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
    ),
  )

  const sql = Context.get(database, SqlClient.SqlClient)

  yield* sql`INSERT INTO thread ${sql.insert({
    id: "thread",
    name: "thread",
    owner: "glass-demo",
    repo: "greeter",
    base_branch: "main",
    harness: "pi",
    folder: "thread",
    created_at: "2026-11-20T00:00:00.000Z",
  })}`

  return database
})

export const subscriptionServices = Subscriptions.layer.pipe(
  Layer.provideMerge(Layer.merge(Transcripts.layer, EventLog.layer)),
)

export const startUsersTurn = Effect.gen(function* () {
  const transcripts = yield* Transcripts
  yield* transcripts.startOrQueue("thread", {
    message: "Look after the PR",
    images: [],
    context: null,
  })

  return yield* transcripts.runningTurn("thread")
})
