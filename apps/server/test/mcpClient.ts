import { fetch, Headers } from "@effect/platform-node/Undici"
import { Effect, Redacted, Schema } from "effect"
import { McpSchema } from "effect/ai"
import { PI_CLIENT_NAME } from "../src/agentHost/piGlassTools.ts"
import { GlobalChatCaller, type McpCredentials } from "../src/mcp/McpCredentials.ts"
import { MCP_PATH } from "../src/mcp/mcpHttp.ts"

export interface JsonRpcMessage {
  readonly jsonrpc: "2.0"
  readonly id?: number
  readonly method: string
  readonly params?: Schema.JsonObject
}

const JsonRpcResponse = Schema.fromJsonString(
  Schema.Struct({
    method: Schema.optional(Schema.String),
    result: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Unknown),
  }),
)

const decodeResponse = Schema.decodeUnknownSync(JsonRpcResponse)

export interface McpResponse {
  readonly status: number
  readonly sessionId: string | undefined
  readonly messages: ReadonlyArray<typeof JsonRpcResponse.Type>
}

export const mcpPost = (
  baseUrl: string,
  message: JsonRpcMessage,
  options: {
    readonly bearer?: Redacted.Redacted
    readonly sessionId?: string
    readonly headers?: Record<string, string>
    readonly query?: string
  } = {},
) =>
  Effect.promise(async (): Promise<McpResponse> => {
    const headers = new Headers({
      connection: "close",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...options.headers,
    })

    if (options.bearer !== undefined) {
      headers.set("authorization", `Bearer ${Redacted.value(options.bearer)}`)
    }

    if (options.sessionId !== undefined) headers.set("mcp-session-id", options.sessionId)

    const response = await fetch(`${baseUrl}${MCP_PATH}${options.query ?? ""}`, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
    })

    const text = await response.text()

    const bodies = response.headers.get("content-type")?.startsWith("text/event-stream")
      ? text.split("\n").flatMap((line) => (line.startsWith("data:") ? [line.slice(5)] : []))
      : [text]

    return {
      status: response.status,
      sessionId: response.headers.get("mcp-session-id") ?? undefined,
      messages: bodies.filter((body) => body.trim() !== "").map((body) => decodeResponse(body)),
    }
  })

const initializeAs = (clientName: string): JsonRpcMessage => ({
  jsonrpc: "2.0",
  id: 0,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: clientName, version: "1.0.0" },
  },
})

export const initialize = initializeAs("glass-test")

export const connectMcp = Effect.fnUntraced(function* (
  baseUrl: string,
  bearer: Redacted.Redacted,
  clientName = "glass-test",
) {
  const initialized = yield* mcpPost(baseUrl, initializeAs(clientName), { bearer })

  const sessionId = initialized.sessionId

  if (initialized.status !== 200 || sessionId === undefined) {
    return yield* Effect.die(`MCP initialize failed with ${initialized.status}`)
  }

  let lastId = 0

  const send = (message: JsonRpcMessage, credential: Redacted.Redacted = bearer) =>
    mcpPost(baseUrl, message, { bearer: credential, sessionId })

  yield* send({ jsonrpc: "2.0", method: "notifications/initialized" })

  const request = (method: string, params: Schema.JsonObject, credential?: Redacted.Redacted) => {
    const id = ++lastId

    return { id, response: send({ jsonrpc: "2.0", id, method, params }, credential) }
  }

  return {
    send,
    request,
    terminate: (credential: Redacted.Redacted = bearer) =>
      Effect.promise(async () => {
        const response = await fetch(`${baseUrl}${MCP_PATH}`, {
          method: "DELETE",
          headers: {
            connection: "close",
            authorization: `Bearer ${Redacted.value(credential)}`,
            "mcp-session-id": sessionId,
          },
        })

        await response.text()

        return response.status
      }),
    call: (name: string, args: Schema.JsonObject = {}) =>
      request("tools/call", { name, arguments: args }).response.pipe(Effect.map(toolResult)),
  }
})

export const connectGlobalChat = Effect.fnUntraced(function* ({
  baseUrl,
  mcpCredentials,
}: {
  readonly baseUrl: string
  readonly mcpCredentials: McpCredentials["Service"]
}) {
  const caller = GlobalChatCaller.make({
    globalChatId: "global-chat",
    sessionId: "global-session",
  })

  return yield* connectMcp(baseUrl, yield* mcpCredentials.issue(caller), PI_CLIENT_NAME)
})

const decodeTools = Schema.decodeUnknownSync(McpSchema.ListToolsResult)

const decodeToolResult = Schema.decodeUnknownSync(McpSchema.CallToolResult)

const resultOrThrow = (response: McpResponse) => {
  const message = response.messages.find((item) => item.method === undefined)

  if (message?.result === undefined) {
    throw new Error(`MCP ${response.status} without a result: ${JSON.stringify(message?.error)}`)
  }

  return message.result
}

export const listedTools = (response: McpResponse) => decodeTools(resultOrThrow(response)).tools

export const namesOffered = ({ request }: Effect.Success<ReturnType<typeof connectMcp>>) =>
  request("tools/list", {}).response.pipe(
    Effect.map((response) => listedTools(response).map(({ name }) => name)),
  )

export const toolResult = (response: McpResponse) => decodeToolResult(resultOrThrow(response))

export const toolText = (result: typeof McpSchema.CallToolResult.Type) =>
  result.content.map((block) => ("text" in block ? block.text : "")).join("\n")

export const decodeStructured = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => {
  const decode = Schema.decodeUnknownSync(schema)

  return (result: typeof McpSchema.CallToolResult.Type) => {
    if (result.isError) throw new Error(toolText(result))

    return decode(result.structuredContent)
  }
}
