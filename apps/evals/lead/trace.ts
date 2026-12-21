import { Predicate } from "effect"
import { readFileSync } from "node:fs"

interface Block {
  readonly type: string
  readonly text?: string
  readonly thinking?: string
  readonly id?: string
  readonly name?: string
  readonly input?: unknown
  readonly content?: string | ReadonlyArray<Block>
}

interface Entry {
  readonly type: string
  readonly model?: string
  readonly subtype?: string
  readonly systemPrompt?: { readonly append?: string }
  readonly message?: { readonly model?: string; readonly content: string | ReadonlyArray<Block> }
  readonly total_cost_usd?: number
  readonly modelUsage?: Readonly<
    Record<
      string,
      {
        readonly inputTokens: number
        readonly outputTokens: number
        readonly cacheReadInputTokens: number
        readonly cacheCreationInputTokens: number
      }
    >
  >
}

const textOf = (content: Block["content"] = "") =>
  Predicate.isString(content)
    ? content
    : content.map((block) => block.text ?? `[${block.type}]`).join("\n")

export const readTrace = (file: string) => {
  const entries = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line): Entry => JSON.parse(line))

  const turns = entries.flatMap(({ type, systemPrompt, message }) => {
    if (type === "options")
      return [
        { role: "system", content: `[Claude Code's own prompt, then:]\n\n${systemPrompt?.append}` },
      ]

    if (type === "prompt") return [{ role: "user", content: textOf(message?.content) }]

    const blocks = Predicate.isString(message?.content) ? [] : (message?.content ?? [])

    if (type === "assistant")
      return blocks.map((block) =>
        block.type === "tool_use"
          ? { role: "tool_call", name: block.name, content: JSON.stringify(block.input, null, 2) }
          : {
              role: "assistant",
              content: block.text ?? "",
              thinking: block.thinking || undefined,
            },
      )

    if (type === "user")
      return blocks
        .filter((block) => block.type === "tool_result")
        .map((block) => ({ role: "tool_result", content: textOf(block.content) }))

    return []
  })

  const last = entries.findLast(({ type }) => type === "result")
  const usages = Object.values(last?.modelUsage ?? {})

  const total = (count: (usage: (typeof usages)[number]) => number) =>
    usages.reduce((sum, usage) => sum + count(usage), 0)

  return {
    turns,
    models: [
      ...new Set(
        entries.flatMap(({ type, message }) =>
          type === "assistant" && message?.model ? [message.model] : [],
        ),
      ),
    ],
    cost: last?.total_cost_usd,
    usage: last && {
      input_tokens: total(({ inputTokens }) => inputTokens),
      output_tokens: total(({ outputTokens }) => outputTokens),
      cache_read_input_tokens: total((usage) => usage.cacheReadInputTokens),
      cache_creation_input_tokens: total((usage) => usage.cacheCreationInputTokens),
    },
  }
}
