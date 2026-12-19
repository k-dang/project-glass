import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { Predicate } from "effect"
import { existsSync, readFileSync } from "node:fs"
import type { Evidence } from "./model.ts"

export const readLines = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line) => (line === "" ? [] : [JSON.parse(line)]))
    : []

const shownOutput = (content: string | ReadonlyArray<{ type: string; text?: string }> = "") =>
  Predicate.isString(content)
    ? content
    : content.map(({ type, text }) => text ?? `(${type})`).join("\n")

const entriesOf = (message: SDKMessage): Evidence["trace"] => {
  if (message.type === "assistant")
    return message.message.content.flatMap((block): Evidence["trace"] => {
      if (block.type === "text") return [{ role: "assistant", content: block.text }]

      return block.type === "tool_use"
        ? [
            {
              role: "tool_call",
              name: block.name,
              content: JSON.stringify(block.input, null, 2),
            },
          ]
        : []
    })

  if (message.type === "user" && !Predicate.isString(message.message.content))
    return message.message.content.flatMap((block) =>
      block.type === "tool_result"
        ? [{ role: "tool_result", content: shownOutput(block.content) }]
        : [],
    )

  return []
}

export const traceOf = (
  instructions: string,
  [first = "", ...later]: ReadonlyArray<string>,
  messages: ReadonlyArray<SDKMessage>,
): Evidence["trace"] => [
  { role: "system", content: instructions === "" ? "(no Lead instructions)" : instructions },
  { role: "user", content: first },
  ...messages.flatMap((message) => {
    if (message.type !== "result") return entriesOf(message)

    const next = later.shift()

    return next === undefined ? [] : [{ role: "user" as const, content: next }]
  }),
]

export const servedOf = (messages: ReadonlyArray<SDKMessage>) => {
  const last = messages.findLast((message) => message.type === "result")
  const used = Object.values(last?.modelUsage ?? {})

  const models = messages.flatMap((message) =>
    message.type === "assistant" && message.parent_tool_use_id === null
      ? [message.message.model]
      : [],
  )

  const total = (
    key: "inputTokens" | "outputTokens" | "cacheReadInputTokens" | "cacheCreationInputTokens",
  ) => used.reduce((sum, usage) => sum + usage[key], 0)

  return {
    model: [...new Set(models)].join(", "),
    stopReason: last?.stop_reason ?? "",
    usage: {
      input_tokens: total("inputTokens"),
      output_tokens: total("outputTokens"),
      cache_read_input_tokens: total("cacheReadInputTokens"),
      cache_creation_input_tokens: total("cacheCreationInputTokens"),
    },
    costUsd: last?.total_cost_usd ?? 0,
  }
}
