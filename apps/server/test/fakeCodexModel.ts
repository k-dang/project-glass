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

type Answer = { readonly text: string; readonly delay?: number } | { readonly script: string }

const textOf = (content: typeof Item.Type.output) =>
  Predicate.isString(content) ? content : (content ?? []).map(({ text }) => text ?? "").join("\n")

const replyTo = ({ input }: typeof Request.Type): Answer => {
  const last = input.findLast(
    ({ type, role }) => role === "user" || type === "custom_tool_call_output",
  )

  if (last?.type === "custom_tool_call_output")
    return { text: `The fake model saw: ${textOf(last.output).slice(0, 200)}` }

  const words = textOf(last?.content)
  const call = scriptedCall(words)

  if (call === undefined)
    return /\bslowly\b/i.test(words)
      ? { text: slowReply, delay: 300 }
      : { text: `Fake reply to: ${words}` }

  return {
    script:
      "command" in call
        ? `text((await tools.exec_command(${JSON.stringify({ cmd: call.command })})).output)`
        : `text(await tools.${GLASS_TOOLS_MCP_PREFIX}${call.glassTool}(${JSON.stringify(call.input)}))`,
  }
}

const outputEvents = (id: string, answer: Answer) => {
  if ("script" in answer)
    return [
      sseEvent("response.output_item.done", {
        output_index: 0,
        item: { type: "custom_tool_call", id, call_id: id, name: "exec", input: answer.script },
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

const eventsFor = (answer: Answer) => {
  const id = randomUUID()

  return [
    sseEvent("response.created", { response: { id } }),
    ...outputEvents(id, answer),
    sseEvent("response.completed", {
      response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    }),
  ]
}

export const startFakeCodexModel = (
  beforeReply: (response: ServerResponse) => Promise<void> | undefined,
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

    // WARNING: In Auto mode Codex asks the model to approve each command the sandbox doesn't cover, and takes any other answer as a refusal.
    const reviewing = request.headers["x-openai-subagent"] === "guardian"
    const reply: Answer = reviewing ? { text: '{"outcome":"allow"}' } : replyTo(decoded.success)

    console.log(
      `${new Date().toISOString()} responses ${decoded.success.model} -> ${reviewing ? "approval" : "text" in reply ? "text" : "exec"}`,
    )
    response.writeHead(200, { "content-type": "text/event-stream" })
    sendChunks(response, eventsFor(reply), "text" in reply ? (reply.delay ?? 0) : 0)
  }

  return listenLocally(createServer((request, response) => void answer(request, response)))
}

// WARNING: With plugins or apps on, Codex calls github.com and chatgpt.com as it opens a thread.
const config = (url: string) => `model = "gpt-6-luna"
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
  writeFileSync(join(home, "config.toml"), config(url))

  return { CODEX_HOME: home }
}
