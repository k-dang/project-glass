import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { Effect, Layer, type Schema, Stream } from "effect"
import type { Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"
import { EventLog } from "../src/EventLog"
import { McpCaller, ThreadCaller } from "../src/mcp/McpCredentials"
import { migrationLoader } from "../src/Migrations"
import { Subscriptions } from "../src/Subscriptions"
import { Transcripts } from "../src/Transcripts"

export const insertThread = Effect.fnUntraced(function* (
  id: string,
  startedBy: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient

  yield* sql`INSERT INTO thread ${sql.insert({
    id,
    name: id,
    owner: "glass-demo",
    repo: "greeter",
    base_branch: "main",
    harness: "pi",
    folder: id,
    created_at: "2026-11-20T00:00:00.000Z",
    started_by: startedBy,
  })}`
})

export const databaseWithAThread = Effect.gen(function* () {
  const database = yield* Layer.build(
    SqliteMigrator.layer({ loader: migrationLoader }).pipe(
      Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
    ),
  )

  yield* insertThread("thread").pipe(Effect.provide(database))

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

export const callTool = <Tools extends Record<string, Tool.Any>, Name extends keyof Tools>(
  toolkit: Toolkit.Toolkit<Tools>,
  caller: { readonly threadId: string; readonly turnId: string | null },
  name: Name,
  input: Tool.ParametersEncoded<Tools[Name]> & Schema.Json,
) =>
  Effect.gen(function* () {
    const tools = yield* toolkit
    const [answer] = yield* tools.handle(name, input).pipe(Stream.unwrap, Stream.runCollect)

    return answer!.encodedResult
  }).pipe(Effect.provideService(McpCaller, new ThreadCaller(caller)))
