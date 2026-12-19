import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { existsSync, readFileSync } from "node:fs"

export const readLines = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line) => (line === "" ? [] : [JSON.parse(line)]))
    : []

export const servedOf = (messages: ReadonlyArray<SDKMessage>) => {
  const last = messages.findLast((message) => message.type === "result")

  const models = messages.flatMap((message) =>
    message.type === "assistant" && message.parent_tool_use_id === null
      ? [message.message.model]
      : [],
  )

  return {
    model: [...new Set(models)].join(", "),
    costUsd: last?.total_cost_usd ?? 0,
  }
}
