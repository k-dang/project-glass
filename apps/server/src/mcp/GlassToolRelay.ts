import { Context, Data, Deferred, Effect, Layer, Predicate, Schema, Struct } from "effect"
import { McpSchema, McpServer, type Tool, type Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"
import { failedToolCall, OfferedTool, type RelayedToolCall } from "../agentHost/protocol"
import { annotateUnit, withUnit } from "../wideEvents"
import { ThreadCaller, McpCaller } from "./McpCredentials"
import { LeadsOnly, RELAY_CLIENT_NAME } from "./toolAudience"
import { warn } from "../diagnosticLog"

export type ToolCallOrigin = Data.TaggedEnum<{
  Sandbox: { readonly threadId: string }
  ThisDevice: {}
}>

export const ToolCallOrigin = Data.taggedEnum<ToolCallOrigin>()

export const refused = failedToolCall(
  "Glass doesn't know this Thread as the one calling, so it refused the call.",
)

const callerUnchecked = failedToolCall(
  "Glass couldn't check which Thread is calling, so it didn't run the tool. Try again.",
)

const MAX_LOGGED_ERROR_CHARS = 1_000

const errorOf = ({ content }: McpSchema.CallToolResult) =>
  content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .slice(0, MAX_LOGGED_ERROR_CHARS)

type Registration = Parameters<McpServer.McpServer["Service"]["addTool"]>[0]

type ThreadTools = ReadonlyMap<string, Registration>

const threadProfile = {
  protocolVersion: "2025-11-25" as const,
  capabilities: new McpSchema.ClientCapabilities({}),
  clientInfo: Schema.decodeSync(McpSchema.Implementation)({
    name: RELAY_CLIENT_NAME,
    version: "1.0.0",
  }),
}

const threadRequest = McpSchema.McpRequestContext.of({
  clientId: -1,
  protocolVersion: threadProfile.protocolVersion,
  clientCapabilities: threadProfile.capabilities,
  clientInfo: threadProfile.clientInfo,
})

const decodeCallers = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sandboxProvider: Schema.NullOr(Schema.String),
      forReview: Schema.BooleanFromBit,
    }),
  ),
)

export class GlassToolRelay extends Context.Service<
  GlassToolRelay,
  {
    readonly tools: Effect.Effect<ReadonlyArray<OfferedTool>>
    readonly register: (tools: ThreadTools) => Effect.Effect<void>
    readonly answer: (
      origin: ToolCallOrigin,
      call: RelayedToolCall,
    ) => Effect.Effect<McpSchema.CallToolResult>
  }
>()("@glass/server/GlassToolRelay") {
  static readonly layer = Layer.effect(
    GlassToolRelay,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const registered = yield* Deferred.make<ThreadTools>()

      const isLocalWork = (threadId: string) =>
        sql`
          SELECT sandbox_provider AS sandboxProvider, review_brief IS NOT NULL AS forReview
          FROM thread WHERE id = ${threadId}
        `.pipe(
          Effect.flatMap(decodeCallers),
          Effect.map(
            ([found]) => found !== undefined && found.sandboxProvider === null && !found.forReview,
          ),
        )

      const accepts = (origin: ToolCallOrigin, threadId: string) =>
        ToolCallOrigin.$match(origin, {
          Sandbox: (sandbox) => Effect.succeed(sandbox.threadId === threadId),
          ThisDevice: () => isLocalWork(threadId),
        })

      const dispatch = (call: RelayedToolCall) =>
        Effect.gen(function* () {
          const registration = (yield* Deferred.await(registered)).get(call.name)

          if (registration === undefined) return failedToolCall(`Tool '${call.name}' not found`)

          const result = yield* registration.handle(call.arguments).pipe(
            Effect.provideService(
              McpCaller,
              ThreadCaller.make({ threadId: call.threadId, turnId: call.turnId }),
            ),
            Effect.provideService(McpSchema.McpRequestContext, threadRequest),
            Effect.updateContext((context: Context.Context<never>) =>
              Context.omit(McpSchema.McpServerClient)(context),
            ),
            Effect.catch(({ message }) => Effect.succeed(failedToolCall(message))),
          )

          return Predicate.isTagged(result, "InputRequired")
            ? failedToolCall("Client input is not supported by this MCP protocol")
            : result
        }).pipe(Effect.withSpan("GlassToolRelay.callTool"))

      return GlassToolRelay.of({
        tools: Deferred.await(registered).pipe(
          Effect.map((tools) =>
            Array.from(tools.values(), ({ tool, annotations }) =>
              OfferedTool.make(
                Struct.assign(tool, { leadsOnly: Context.get(annotations, LeadsOnly) }),
              ),
            ),
          ),
        ),
        register: (tools) => Deferred.succeed(registered, tools).pipe(Effect.asVoid),
        answer: (origin, call) =>
          Effect.gen(function* () {
            const result = yield* accepts(origin, call.threadId).pipe(
              Effect.flatMap((accepted) => (accepted ? dispatch(call) : Effect.succeed(refused))),
              Effect.catch((cause) =>
                warn("Couldn't look up a tool's caller", cause).pipe(Effect.as(callerUnchecked)),
              ),
            )

            yield* annotateUnit(
              result.isError === true
                ? { tool_failed: true, tool_error: errorOf(result) }
                : { tool_failed: false },
            )

            return result
          }).pipe(withUnit("GlassToolRelay.answer", { tool: call.name, caller_id: call.threadId })),
      })
    }),
  )
}

export const registerGlassTools = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer
      const relay = yield* GlassToolRelay
      const threadTools = new Map<string, Registration>()

      yield* McpServer.registerToolkit(toolkit).pipe(
        Effect.provideService(McpServer.McpServer, {
          ...server,
          addTool: (registration) => {
            const enabled = Context.getOrUndefined(registration.annotations, McpSchema.EnabledWhen)

            if (enabled === undefined || enabled(threadProfile)) {
              threadTools.set(registration.tool.name, registration)
            }

            return server.addTool(registration)
          },
        }),
      )

      yield* relay.register(threadTools)
    }),
  )
