import { Effect, Option, Predicate, Result, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { GLASS_TOOLS_MCP_PREFIX } from "../src/agentHost/toolCalls.ts"
import { wantsQuestion } from "./fakeModelProvider.ts"
import { listenLocally } from "./ports.ts"

const TextBlock = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
})

const Content = Schema.Union([Schema.String, Schema.Array(TextBlock)])

const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  content: Schema.optional(Content),
})

const Message = Schema.Struct({
  role: Schema.String,
  content: Schema.Union([Schema.String, Schema.Array(Block)]),
})

const Request = Schema.fromJsonString(
  Schema.Struct({
    system: Schema.optional(Content),
    model: Schema.optional(Schema.String),
    output_config: Schema.optional(Schema.Struct({ effort: Schema.optional(Schema.String) })),
    stream: Schema.optional(Schema.Boolean),
    tools: Schema.optional(Schema.Array(Schema.Unknown)),
    messages: Schema.optional(Schema.Array(Message)),
  }),
)

type Block = typeof Block.Type

type Message = typeof Message.Type

export type FakeAnthropicRequest = typeof Request.Type

type Answer =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_use"; readonly name: string; readonly input: Schema.Json }

type Reply =
  | Answer
  | { readonly type: "error"; readonly message: string; readonly afterMs?: number }

const blocks = (message: Message | undefined): ReadonlyArray<Block> =>
  message === undefined
    ? []
    : Predicate.isString(message.content)
      ? [{ type: "text", text: message.content }]
      : message.content

const textOf = (content: typeof Content.Type | undefined): string =>
  Predicate.isString(content)
    ? content
    : (content ?? []).map((block) => block.text ?? "").join("\n")

const isSystemReminder = (text: string | undefined) => (text ?? "").startsWith("<system-reminder>")

const lastWords = (message: Message | undefined) =>
  blocks(message)
    .filter((block) => block.type === "text" && !isSystemReminder(block.text))
    .at(-1)?.text ?? ""

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const isSideRequest = (request: FakeAnthropicRequest) => (request.tools ?? []).length === 0

const isUser = (message: Message) => message.role === "user"

const lastUser = (request: FakeAnthropicRequest) => request.messages?.findLast(isUser)

const toolResultOf = (message: Message | undefined) =>
  blocks(message).find((block) => block.type === "tool_result")

export const lastUserWords = (request: FakeAnthropicRequest) => lastWords(lastUser(request))

export const instructedTask = (request: FakeAnthropicRequest, instructions: string) => {
  if (isSideRequest(request) || !textOf(request.system).includes(instructions)) return undefined

  const result = toolResultOf(lastUser(request))

  return {
    prompt: lastWords(request.messages?.find(isUser)),
    result: result && textOf(result.content),
  }
}

export const scriptedCall = (words: string) => {
  const glassCall = /^call:(\S+) (.+)$/.exec(words.split("\n")[0] ?? "")

  if (glassCall !== null)
    return Option.getOrUndefined(
      Option.map(decodeJson(glassCall[2]!), (input) => ({ glassTool: glassCall[1]!, input })),
    )

  const command = /`([^`]+)`/.exec(words)?.[1]

  return command === undefined ? undefined : { command }
}

export const replyTo = (request: FakeAnthropicRequest): Reply => {
  const last = lastUser(request)

  if (isSideRequest(request)) return { type: "text", text: "Fake session" }

  const words = lastWords(last)
  const result = toolResultOf(last)

  const onlyCancelledToolResult = result !== undefined && words === ""

  if (onlyCancelledToolResult)
    return { type: "text", text: `The fake model saw: ${textOf(result.content).slice(0, 200)}` }

  const call = scriptedCall(words)

  if (call !== undefined)
    return "command" in call
      ? {
          type: "tool_use",
          name: "Bash",
          input: {
            command: call.command,
            description: `Run ${call.command}`,
            ...(/\bin the background\b/i.test(words) && { run_in_background: true }),
          },
        }
      : { type: "tool_use", name: `${GLASS_TOOLS_MCP_PREFIX}${call.glassTool}`, input: call.input }

  if (wantsQuestion(words) && words.includes("date format"))
    return {
      type: "tool_use",
      name: "AskUserQuestion",
      input: {
        questions: [
          {
            header: "Dates",
            question: "Which date format should the greeting use?",
            multiSelect: false,
            options: [
              { label: "1 Jan 2027", description: "Reads the same everywhere" },
              { label: "2027-01-01", description: "Sorts well in logs" },
            ],
          },
        ],
      },
    }

  if (wantsQuestion(words))
    return {
      type: "tool_use",
      name: "AskUserQuestion",
      input: {
        questions: [
          {
            header: "Scope",
            question: "Which files should I look at?",
            multiSelect: false,
            options: [
              { label: "Only the README", description: "The quickest overview" },
              { label: "Everything", description: "Every file in the checkout" },
            ],
          },
        ],
      },
    }

  return { type: "text", text: `Fake reply to: ${words}` }
}

const send = (response: ServerResponse, status: number, body: Schema.Json) => {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

export const sseEvent = (type: string, data: Readonly<Record<string, Schema.Json>>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

const stream = (response: ServerResponse, model: string, reply: Answer) => {
  const id = `msg_${randomUUID()}`

  const event = (type: string, data: Readonly<Record<string, Schema.Json>>) =>
    response.write(sseEvent(type, data))

  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  event("message_start", {
    message: {
      id,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 0 },
    },
  })

  if (reply.type === "text") {
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } })

    for (const piece of reply.text.split(/(?<= )/))
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: piece } })
  } else {
    event("content_block_start", {
      index: 0,
      content_block: { type: "tool_use", id: `toolu_${randomUUID()}`, name: reply.name, input: {} },
    })
    event("content_block_delta", {
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(reply.input) },
    })
  }

  event("content_block_stop", { index: 0 })
  event("message_delta", {
    delta: { stop_reason: reply.type === "text" ? "end_turn" : "tool_use", stop_sequence: null },
    usage: { output_tokens: 1 },
  })
  event("message_stop", {})
  response.end()
}

const message = (model: string, reply: Answer) => ({
  id: `msg_${randomUUID()}`,
  type: "message",
  role: "assistant",
  model,
  content: [
    reply.type === "text"
      ? reply
      : { type: "tool_use", id: `toolu_${randomUUID()}`, name: reply.name, input: reply.input },
  ],
  stop_reason: reply.type === "text" ? "end_turn" : "tool_use",
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
})

export const startFakeAnthropic = Effect.fnUntraced(function* (
  beforeReply?: (response: ServerResponse) => Promise<void> | undefined,
) {
  let respond: (request: FakeAnthropicRequest) => Reply | Promise<Reply> = replyTo

  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? "").split("?")[0] ?? ""

    if (request.method !== "POST" || !path.startsWith("/v1/messages"))
      return send(response, 404, { type: "error", error: { type: "not_found_error" } })

    if (path === "/v1/messages/count_tokens") return send(response, 200, { input_tokens: 1 })

    let body = ""

    for await (const chunk of request) body += chunk
    const decoded = Schema.decodeUnknownResult(Request)(body)

    if (Result.isFailure(decoded))
      return send(response, 400, { type: "error", error: { type: "invalid_request_error" } })

    const parsed = decoded.success
    const model = parsed.model ?? "claude-fake"

    if (beforeReply && !response.destroyed) await beforeReply(response)

    if (response.destroyed) return

    const reply = await respond(parsed)

    console.log(
      `${new Date().toISOString()} messages ${model} -> ${reply.type === "tool_use" ? reply.name : reply.type}`,
    )

    if (reply.type === "error") {
      setTimeout(
        () =>
          send(response, 400, {
            type: "error",
            error: { type: "invalid_request_error", message: reply.message },
          }),
        reply.afterMs ?? 0,
      )

      return
    }

    return parsed.stream === true
      ? stream(response, model, reply)
      : send(response, 200, message(model, reply))
  }

  const url = yield* listenLocally(
    createServer((request, response) => void answer(request, response)),
  )

  return {
    url,
    respond: (reply: (request: FakeAnthropicRequest) => Reply | Promise<Reply>) =>
      Effect.sync(() => {
        respond = reply
      }),
  }
})
