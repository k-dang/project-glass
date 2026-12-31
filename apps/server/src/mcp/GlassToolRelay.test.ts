import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Context, Effect, Layer, Option, Predicate, Schema } from "effect"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"
import { initialize, toolText } from "../../test/mcpClient"
import { migrationLoader } from "../Migrations"
import type { RelayedToolCall } from "../agentHost/protocol"
import { GlassToolRelay, refused, registerGlassTools, ToolCallOrigin } from "./GlassToolRelay"
import { McpCaller } from "./McpCredentials"
import { forThreads } from "./toolAudience"
import { wideEvents } from "../wideEvents"

const localId = "381aef83-f162-4a11-b882-7fe2b607fc57"

const thread = (id: string, sandboxProvider: string | null, reviewBrief: string | null) => ({
  id,
  name: id,
  owner: "glass-demo",
  repo: "greeter",
  base_branch: "main",
  harness: "pi",
  folder: id,
  created_at: "2026-11-20T00:00:00.000Z",
  sandbox_provider: sandboxProvider,
  review_brief: reviewBrief,
})

const TestTools = Toolkit.make(
  Tool.make("caller", { success: Schema.String }),
  Tool.make("say", {
    parameters: Schema.Struct({ message: Schema.String }),
    success: Schema.String,
  }),
)

const relay = Effect.gen(function* () {
  const context = yield* Layer.build(
    registerGlassTools(TestTools).pipe(
      Layer.provide(
        TestTools.toLayer({
          caller: () =>
            Effect.gen(function* () {
              const caller = yield* McpCaller.current
              const client = yield* Effect.serviceOption(McpSchema.McpServerClient)

              if (Option.isSome(client)) return "client"

              return Predicate.isTagged(caller, "Thread") ? caller.threadId : caller._tag
            }),
          say: ({ message }) => Effect.succeed(`Said ${message.length}`),
        }),
      ),
      Layer.provideMerge(GlassToolRelay.layer),
      Layer.provide(McpServer.McpServer.layer),
      Layer.provideMerge(
        SqliteMigrator.layer({ loader: migrationLoader }).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
        ),
      ),
    ),
  )

  const sql = Context.get(context, SqlClient.SqlClient)

  yield* sql`INSERT INTO thread ${sql.insert([
    thread(localId, null, null),
    thread("sandboxed", "fake", null),
    thread("review", null, "{}"),
  ])}`

  const glassToolRelay = Context.get(context, GlassToolRelay)

  return (
    origin: ToolCallOrigin,
    threadId: string,
    call: Pick<RelayedToolCall, "name" | "arguments"> = { name: "caller", arguments: {} },
  ) => glassToolRelay.answer(origin, { callId: "call", threadId, turnId: null, ...call })
})

it.effect("dispatches with the Thread identity and no inherited session client", () =>
  Effect.gen(function* () {
    const answer = yield* relay

    const initializePayload = Schema.decodeUnknownSync(McpSchema.Initialize.payloadSchema)(
      initialize.params,
    )

    const result = yield* answer(ToolCallOrigin.ThisDevice(), localId).pipe(
      Effect.provide(
        Layer.mock(McpSchema.McpServerClient)({
          clientId: 1,
          protocolVersion: "2025-11-25",
          clientCapabilities: initializePayload.capabilities,
          clientInfo: initializePayload.clientInfo,
          initializePayload,
        }),
      ),
    )

    assert.strictEqual(toolText(result), localId)
  }),
)

it.effect("refuses a Sandbox's call stamped with another Thread", () =>
  Effect.gen(function* () {
    const answer = yield* relay

    assert.deepStrictEqual(
      yield* answer(ToolCallOrigin.Sandbox({ threadId: "sandboxed" }), localId),
      refused,
    )
  }),
)

it.effect(
  "refuses this device's call for a Sandbox's, an Agent review's or an unknown Thread",
  () =>
    Effect.gen(function* () {
      const answer = yield* relay

      assert.deepStrictEqual(
        yield* Effect.forEach(["sandboxed", "review", "unknown"], (id) =>
          answer(ToolCallOrigin.ThisDevice(), id),
        ),
        [refused, refused, refused],
      )
    }),
)

it.effect(
  "logs each call as one unit, with its caller and whether it failed but not its arguments",
  () =>
    Effect.gen(function* () {
      const answer = yield* relay
      const lines: Array<string> = []
      const said = { name: "say", arguments: { message: "a tool's argument" } }

      yield* Effect.all([
        answer(ToolCallOrigin.ThisDevice(), localId, said),
        answer(ToolCallOrigin.ThisDevice(), "unknown", said),
        answer(ToolCallOrigin.ThisDevice(), localId, { name: "missing", arguments: {} }),
      ]).pipe(Effect.provide(wideEvents("backend", (line) => lines.push(line))))

      assert.notInclude(lines.join(""), "a tool's argument")
      assert.deepStrictEqual(
        lines.map((line) => {
          const { event, tool, caller_id, tool_failed, tool_error } = JSON.parse(line)

          return { event, tool, caller_id, tool_failed, tool_error }
        }),
        [
          {
            event: "GlassToolRelay.answer",
            tool: "say",
            caller_id: localId,
            tool_failed: false,
            tool_error: undefined,
          },
          {
            event: "GlassToolRelay.answer",
            tool: "say",
            caller_id: "unknown",
            tool_failed: true,
            tool_error:
              "Glass doesn't know this Thread as the one calling, so it refused the call.",
          },
          {
            event: "GlassToolRelay.answer",
            tool: "missing",
            caller_id: localId,
            tool_failed: true,
            tool_error: "Tool 'missing' not found",
          },
        ],
      )
    }),
)

it.effect(
  "offers a Thread's host the tools for Threads, and neither offers nor runs a tool that isn't for Threads",
  () =>
    Effect.gen(function* () {
      const offered = Tool.make("for_threads", { success: Schema.String }).annotateMerge(forThreads)

      const tools = Toolkit.make(
        offered,
        Tool.make("for_another_client", { success: Schema.String }).annotate(
          McpSchema.EnabledWhen,
          ({ clientInfo }) => clientInfo?.name === "another-client",
        ),
      )

      const context = yield* Layer.build(
        registerGlassTools(tools).pipe(
          Layer.provide(
            tools.toLayer({
              for_threads: () => Effect.succeed("ran"),
              for_another_client: () => Effect.succeed("ran"),
            }),
          ),
          Layer.provideMerge(GlassToolRelay.layer),
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provideMerge(
            SqliteMigrator.layer({ loader: migrationLoader }).pipe(
              Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
            ),
          ),
        ),
      )

      const sql = Context.get(context, SqlClient.SqlClient)
      yield* sql`INSERT INTO thread ${sql.insert([thread("sandboxed", "fake", null)])}`

      yield* Context.get(context, McpServer.McpServer).addTool({
        tool: new McpSchema.Tool({
          name: "session_only",
          inputSchema: { type: "object", properties: {} },
        }),
        annotations: Context.empty(),
        handle: () => Effect.succeed(new McpSchema.CallToolResult({ content: [] })),
      })

      const glassToolRelay = Context.get(context, GlassToolRelay)

      assert.deepStrictEqual(
        (yield* glassToolRelay.tools).map(({ name }) => name),
        ["for_threads"],
      )

      for (const name of ["for_another_client", "session_only"]) {
        const called = yield* glassToolRelay.answer(
          ToolCallOrigin.Sandbox({ threadId: "sandboxed" }),
          {
            callId: "call",
            threadId: "sandboxed",
            turnId: null,
            name,
            arguments: {},
          },
        )

        assert.isTrue(called.isError)
      }
    }),
)
