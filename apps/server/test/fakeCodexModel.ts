import { Predicate, Result, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"
import { GLASS_TOOLS_MCP_PREFIX } from "../src/agentHost/toolCalls"
import { slowReply } from "./demoScript"
import { scriptedCall, sseEvent } from "./fakeAnthropic"
import { sendChunks } from "./fakeModelProvider"
import { listenLocally } from "./ports"

const QUESTION_TOOL = "request_user_input"

const ASYNC_QUESTION_TOOL = "request_user_input_async"

const Content = Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) }))

const Item = Schema.Struct({
  type: Schema.String,
  role: Schema.optional(Schema.String),
  content: Schema.optional(Content),
  output: Schema.optional(Schema.Union([Schema.String, Content])),
})

const Request = Schema.fromJsonString(
  Schema.Struct({ model: Schema.String, input: Schema.Array(Item) }),
)

export type CodexAnswer =
  | { readonly text: string; readonly delay?: number }
  | { readonly script: string }
  | { readonly tool: string; readonly input: Schema.Json }

const textOf = (content: typeof Item.Type.output) =>
  Predicate.isString(content) ? content : (content ?? []).map(({ text }) => text ?? "").join("\n")

export type CodexRequest = typeof Request.Type

export const codexTool = (name: string, input: Schema.Json): CodexAnswer => ({
  script: `text(await tools.${name}(${JSON.stringify(input)}))`,
})

export const toolOutputs = ({ input }: CodexRequest) =>
  input.flatMap(({ type, output }) => (type === "custom_tool_call_output" ? [textOf(output)] : []))

export const lastWordsIn = ({ input }: CodexRequest) =>
  textOf(input.findLast(({ role }) => role === "user")?.content)

export const wordsIn = ({ input }: CodexRequest, role: string) =>
  input.flatMap((item) => (item.role === role ? [textOf(item.content)] : [])).join("\n")

const replyTo = ({ input }: CodexRequest): CodexAnswer => {
  const last = input.findLast(
    ({ type, role }) =>
      role === "user" || type === "custom_tool_call_output" || type === "function_call_output",
  )

  if (last?.type === "function_call_output") return { text: slowReply, delay: 150 }

  if (last?.type === "custom_tool_call_output")
    return { text: `The fake model saw: ${textOf(last.output).slice(0, 200)}` }

  const words = textOf(last?.content)
  const call = scriptedCall(words)

  if (call === undefined)
    return /\bslowly\b/i.test(words)
      ? { text: slowReply, delay: 40 }
      : { text: `Fake reply to: ${words}` }

  if ("command" in call)
    return {
      script: `text((await tools.exec_command(${JSON.stringify({ cmd: call.command })})).output)`,
    }

  if (call.glassTool === ASYNC_QUESTION_TOOL) return { tool: call.glassTool, input: call.input }

  const prefix = call.glassTool === QUESTION_TOOL ? "message_user__" : GLASS_TOOLS_MCP_PREFIX

  return codexTool(`${prefix}${call.glassTool}`, call.input)
}

const outputEvents = (id: string, answer: CodexAnswer) => {
  if ("script" in answer)
    return [
      sseEvent("response.output_item.done", {
        output_index: 0,
        item: { type: "custom_tool_call", id, call_id: id, name: "exec", input: answer.script },
      }),
    ]

  if ("tool" in answer)
    return [
      sseEvent("response.output_item.done", {
        output_index: 0,
        item: {
          type: "function_call",
          id,
          call_id: id,
          name: answer.tool,
          arguments: JSON.stringify(answer.input),
        },
      }),
    ]

  const message = { type: "message", id, role: "assistant" }

  return [
    sseEvent("response.output_item.added", { output_index: 0, item: { ...message, content: [] } }),
    ...answer.text.split(/(?<= )/).map((delta) =>
      sseEvent("response.output_text.delta", {
        item_id: id,
        output_index: 0,
        content_index: 0,
        delta,
      }),
    ),
    sseEvent("response.output_item.done", {
      output_index: 0,
      item: { ...message, content: [{ type: "output_text", text: answer.text }] },
    }),
  ]
}

const eventsFor = (answer: CodexAnswer) => {
  const id = randomUUID()

  return [
    sseEvent("response.created", { response: { id } }),
    ...outputEvents(id, answer),
    sseEvent("response.completed", {
      response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    }),
  ]
}

const kindOf = (answer: CodexAnswer) => {
  if ("text" in answer) return "text"

  return "tool" in answer ? answer.tool : "exec"
}

export const startFakeCodexModel = (
  beforeReply: (response: ServerResponse) => Promise<void> | undefined,
  scripted: (request: CodexRequest) => CodexAnswer | undefined = () => undefined,
) => {
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const refuse = (status: number) => {
      console.log(`${new Date().toISOString()} ${request.method} ${request.url} -> ${status}`)
      response.writeHead(status).end()
    }

    if (request.method !== "POST" || request.url !== "/v1/responses") return refuse(404)

    let body = ""

    for await (const chunk of request) body += chunk
    const decoded = Schema.decodeUnknownResult(Request)(body)

    if (Result.isFailure(decoded)) return refuse(400)

    if (!response.destroyed) await beforeReply(response)

    if (response.destroyed) return

    const reviewing = request.headers["x-openai-subagent"] === "guardian"

    const reply: CodexAnswer = reviewing
      ? { text: '{"outcome":"allow"}' }
      : (scripted(decoded.success) ?? replyTo(decoded.success))

    console.log(
      `${new Date().toISOString()} responses ${decoded.success.model} -> ${reviewing ? "approval" : kindOf(reply)}`,
    )
    response.writeHead(200, { "content-type": "text/event-stream" })
    sendChunks(response, eventsFor(reply), "text" in reply ? (reply.delay ?? 0) : 0)
  }

  return listenLocally(createServer((request, response) => void answer(request, response)))
}

export const offlineConfig = (url: string) => `model = "gpt-6-luna"
model_provider = "glass-test"

[model_providers.glass-test]
name = "Glass test"
base_url = "${url}/v1"
wire_api = "responses"

[features]
plugins = false
apps = false
`

export const fakeCodexEnvironment = (home: string, url: string) => {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, "config.toml"), offlineConfig(url))

  return { CODEX_HOME: home }
}
