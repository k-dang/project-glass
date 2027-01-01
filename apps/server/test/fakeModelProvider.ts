import { Effect, Predicate, Schema } from "effect"
import { mkdir, writeFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"
import { counter } from "./counter.ts"
import { type PiSettings, writePiLogin, writePiSettings } from "./piLogin.ts"
import type { Ran } from "./demoScript.ts"
import { listenLocally } from "./ports.ts"

const request = Schema.fromJsonString(
  Schema.Struct({
    model: Schema.String,
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.String,
        tool_call_id: Schema.optional(Schema.String),
        content: Schema.optional(
          Schema.NullOr(
            Schema.Union([
              Schema.String,
              Schema.Array(
                Schema.Struct({
                  type: Schema.String,
                  text: Schema.optional(Schema.String),
                  image_url: Schema.optional(Schema.Struct({ url: Schema.String })),
                }),
              ),
            ]),
          ),
        ),
      }),
    ),
    tools: Schema.optional(Schema.Array(Schema.Unknown)),
    reasoning_effort: Schema.optional(Schema.String),
  }),
)

export type FakeModelRequest = typeof request.Type

export const toolNames = ({ tools = [] }: FakeModelRequest) =>
  tools.flatMap((tool) =>
    Predicate.hasProperty(tool, "function") &&
    Predicate.hasProperty(tool.function, "name") &&
    Predicate.isString(tool.function.name)
      ? [tool.function.name]
      : [],
  )

export type FakeModelDelta =
  | { readonly text: string }
  | { readonly thinking: string }
  | {
      readonly toolCall: {
        readonly id: string
        readonly name: string
        readonly arguments: Schema.JsonObject
        readonly ran?: Ran
      }
    }

export const textOf = (message: FakeModelRequest["messages"][number] | undefined) => {
  const content = message?.content

  return Predicate.isString(content)
    ? content
    : (content ?? []).map(({ text }) => text ?? "").join("")
}

export const firstUserText = ({ messages }: FakeModelRequest) =>
  textOf(messages.find(({ role }) => role === "user"))

const toolImages = (messages: FakeModelRequest["messages"], index: number) => {
  const content = messages[index]?.content

  if (messages[index - 1]?.role !== "tool" || !content || Predicate.isString(content)) return false

  const [header, ...images] = content

  return (
    header?.type === "text" &&
    header.text === "Attached image(s) from tool result:" &&
    images.length > 0 &&
    images.every((part) => part.type === "image_url" && part.image_url !== undefined)
  )
}

export const askedIndex = ({ messages }: FakeModelRequest) =>
  messages.findLastIndex(
    (message, index) => message.role === "user" && !toolImages(messages, index),
  )

export const lastUserText = (input: FakeModelRequest) => textOf(input.messages[askedIndex(input)])

export const wantsQuestion = (words: string) => /^(?:please )?ask me\b/i.test(words)

export const commandFor = (
  commandsByMessage: Readonly<Record<string, string>>,
  input: FakeModelRequest,
) =>
  Object.entries(commandsByMessage).find(([message]) => lastUserText(input).includes(message))?.[1]

export const runCommands =
  (commandsByMessage: Readonly<Record<string, string>>) =>
  (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> =>
    input.messages.at(-1)?.role === "tool"
      ? [{ text: "Done." }]
      : [
          {
            toolCall: {
              id: `call-${input.messages.length}`,
              name: "bash",
              arguments: { command: commandFor(commandsByMessage, input) ?? "true" },
            },
          },
        ]

export const FAKE_PI_MODEL = "glass-test/gpt-test"

export interface FakeModelSettings {
  readonly beforeReply?: (response: ServerResponse) => Promise<void> | undefined
  readonly output?: string | ((input: typeof request.Type) => string)
  readonly reply?: (input: FakeModelRequest) => ReadonlyArray<FakeModelDelta>
  readonly failFirst?: number
  readonly hang?: boolean | ((input: FakeModelRequest) => boolean)
  readonly finishReason?: "stop" | "length"
  readonly chunkDelay?: (input: FakeModelRequest) => number
}

interface CompletionDelta {
  readonly content?: string
  readonly reasoning_content?: string
  readonly tool_calls?: ReadonlyArray<{
    readonly index: number
    readonly id: string
    readonly type: "function"
    readonly function: { readonly name: string; readonly arguments: string }
  }>
}

const sseChunk = (delta: CompletionDelta, finishReason: string | null) =>
  `data: ${JSON.stringify({
    id: "test-completion",
    object: "chat.completion.chunk",
    created: 0,
    model: "gpt-test",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`

const replyChunks = (deltas: ReadonlyArray<FakeModelDelta>, finishReason = "stop") => {
  let toolCalls = 0

  const streamed = deltas.map((delta) => {
    if ("text" in delta) return sseChunk({ content: delta.text }, null)

    if ("thinking" in delta) return sseChunk({ reasoning_content: delta.thinking }, null)

    return sseChunk(
      {
        tool_calls: [
          {
            index: toolCalls++,
            id: delta.toolCall.id,
            type: "function",
            function: {
              name: delta.toolCall.name,
              arguments: JSON.stringify(delta.toolCall.arguments),
            },
          },
        ],
      },
      null,
    )
  })

  return [
    ...streamed,
    sseChunk({}, toolCalls > 0 ? "tool_calls" : finishReason),
    "data: [DONE]\n\n",
  ]
}

export const sendChunks = (res: ServerResponse, chunks: ReadonlyArray<string>, delay: number) => {
  const send = ([chunk, ...rest]: ReadonlyArray<string>) => {
    if (res.destroyed) return

    if (chunk === undefined) res.end()
    else {
      res.write(chunk)
      setTimeout(() => send(rest), delay)
    }
  }

  if (delay === 0) res.end(chunks.join(""))
  else send(chunks)
}

export const fakeModelProvider = Effect.fnUntraced(function* (
  home: string,
  initial: FakeModelSettings,
  piSettings: PiSettings = {},
) {
  let settings = initial
  const asked: Array<string> = []
  const received = counter()
  const hung: Array<{ readonly input: FakeModelRequest; readonly res: ServerResponse }> = []

  const reply = (current: FakeModelSettings, input: FakeModelRequest, res: ServerResponse) => {
    const output = Predicate.isFunction(current.output)
      ? current.output(input)
      : (current.output ?? "")

    const chunks = replyChunks(current.reply?.(input) ?? [{ text: output }], current.finishReason)
    sendChunks(res, chunks, current.chunkDelay?.(input) ?? 0)
  }

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    let body = ""

    for await (const chunk of req) body += chunk
    const input = Schema.decodeUnknownSync(request)(body)
    asked.push(lastUserText(input))
    received.add()
    const current = settings

    if (current.failFirst !== undefined && asked.length <= current.failFirst) {
      res.writeHead(500, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "overloaded" } }))

      return
    }

    res.writeHead(200, { "content-type": "text/event-stream" })
    res.flushHeaders()

    if (Predicate.isFunction(current.hang) ? current.hang(input) : current.hang) {
      hung.push({ input, res })

      return
    }

    if (current.beforeReply && !res.destroyed) await current.beforeReply(res)

    if (!res.destroyed) reply(current, input, res)
  }

  const origin = yield* listenLocally(createServer((req, res) => void answer(req, res)))
  const url = `${origin}/v1`
  const directory = join(home, ".pi", "agent")
  writePiLogin(home, "glass-test", "test-pi-key")
  writePiSettings(home, "glass-test", "gpt-test", piSettings)
  yield* Effect.promise(async () => {
    await mkdir(join(home, ".project-glass"), { recursive: true })
    await writeFile(
      join(directory, "models.json"),
      JSON.stringify({
        providers: {
          "glass-test": {
            baseUrl: url,
            api: "openai-completions",
            models: [
              {
                id: "gpt-test",
                reasoning: false,
                input: ["text", "image"],
                contextWindow: 128000,
                maxTokens: 4096,
              },
              {
                id: "gpt-test-thinking",
                name: "GPT Test Thinking",
                reasoning: true,
                input: ["text"],
                contextWindow: 128000,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    )
    await writeFile(
      join(home, ".project-glass", "settings.json"),
      JSON.stringify({
        agentReviewEngine: { harness: "pi", model: FAKE_PI_MODEL, effort: null },
      }),
    )
  })

  return {
    url,
    asked,
    received: received.reached,
    release: (next: FakeModelSettings) =>
      Effect.sync(() => {
        settings = next

        for (const { input, res } of hung.splice(0)) {
          reply(next, input, res)
        }
      }),
  }
})
