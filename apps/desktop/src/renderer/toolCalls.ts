import type { ToolCallPart, TurnPart } from "@glass/contracts"
import { Predicate } from "effect"
import { createContext, type ReactNode } from "react"

export const ToolCallView = createContext<
  ((call: typeof ToolCallPart.Type) => ReactNode | null) | null
>(null)

export const BackgroundToolCalls = createContext<ReadonlySet<string>>(new Set())

export const callStatus = (call: typeof ToolCallPart.Type, inBackground: ReadonlySet<string>) =>
  call.status === "done" && inBackground.has(call.toolCallId) ? "background" : call.status

export const toolCallsOf = (parts: ReadonlyArray<TurnPart>) =>
  parts.filter((part) => Predicate.isTagged(part, "ToolCall"))
