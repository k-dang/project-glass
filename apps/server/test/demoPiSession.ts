import type { Image } from "@glass/contracts"
import { DateTime, type Schema } from "effect"
import { randomBytes } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

type PiContent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly thinking: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string }
  | {
      readonly type: "toolCall"
      readonly id: string
      readonly name: string
      readonly arguments: Schema.JsonObject
    }

type PiMessage =
  | { readonly role: "user"; readonly content: ReadonlyArray<PiContent> }
  | (typeof answered & {
      readonly content: ReadonlyArray<PiContent>
      readonly stopReason: "toolUse" | "stop"
    })
  | {
      readonly role: "toolResult"
      readonly toolCallId: string
      readonly toolName: string
      readonly content: ReadonlyArray<PiContent>
      readonly isError: boolean
    }

type PiEntry =
  | { readonly type: "model_change"; readonly provider: string; readonly modelId: string }
  | { readonly type: "thinking_level_change"; readonly thinkingLevel: string }
  | { readonly type: "message"; readonly message: PiMessage & { readonly timestamp: number } }

const [provider, modelId] = ["glass-test", "gpt-test"]

const noTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

const answered = {
  role: "assistant",
  api: "openai-completions",
  provider,
  model: modelId,
  usage: { ...noTokens, totalTokens: 0, cost: { ...noTokens, total: 0 } },
} as const

export const demoPiSession = (threadId: string, folder: string, startedAt: DateTime.Utc) => {
  const timestamp = DateTime.formatIso(startedAt)

  const lines = [
    JSON.stringify({ type: "session", version: 3, id: threadId, timestamp, cwd: folder }),
  ]

  let parentId: string | null = null

  const add = (at: DateTime.Utc, entry: PiEntry) => {
    const id = randomBytes(4).toString("hex")
    lines.push(JSON.stringify({ id, parentId, timestamp: DateTime.formatIso(at), ...entry }))
    parentId = id
  }

  const addMessage = (at: DateTime.Utc, message: PiMessage) =>
    add(at, {
      type: "message",
      message: { ...message, timestamp: DateTime.toEpochMillis(at) },
    })

  add(startedAt, { type: "model_change", provider, modelId })
  add(startedAt, { type: "thinking_level_change", thinkingLevel: "off" })

  return {
    user: (at: DateTime.Utc, text: string, images: ReadonlyArray<Image>) =>
      addMessage(at, {
        role: "user",
        content: [
          { type: "text", text },
          ...images.map(({ data, mediaType }) => ({
            type: "image" as const,
            data,
            mimeType: mediaType,
          })),
        ],
      }),
    assistant: (at: DateTime.Utc, content: ReadonlyArray<PiContent>) =>
      addMessage(at, {
        ...answered,
        content,
        stopReason: content.some(({ type }) => type === "toolCall") ? "toolUse" : "stop",
      }),
    toolResult: (at: DateTime.Utc, toolCallId: string, toolName: string, text: string) =>
      addMessage(at, {
        role: "toolResult",
        toolCallId,
        toolName,
        content: [{ type: "text", text }],
        isError: false,
      }),
    save: (sessions: string) => {
      mkdirSync(sessions, { recursive: true })
      writeFileSync(
        join(sessions, `${timestamp.replaceAll(/[:.]/g, "-")}_${threadId}.jsonl`),
        `${lines.join("\n")}\n`,
      )
    },
  }
}

export const piSessionsOf = (folder: string) =>
  `--${folder.replace(/^[/\\]/, "").replaceAll(/[/\\:]/g, "-")}--`
