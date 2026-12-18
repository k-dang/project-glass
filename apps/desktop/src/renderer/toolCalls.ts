import { useAtomValue } from "@effect/atom-react"
import type { ToolCallPart, TurnPart } from "@glass/contracts"
import { Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { createContext, type ReactNode, use } from "react"

export const ToolCallView = createContext<
  ((call: typeof ToolCallPart.Type) => ReactNode | null) | null
>(null)

export const emptyBackgroundCalls: ReadonlySet<string> = new Set()

export const emptyBackgroundToolCallsAtom: Atom.Atom<ReadonlySet<string>> =
  Atom.make(emptyBackgroundCalls)

export const BackgroundToolCalls = createContext<Atom.Atom<ReadonlySet<string>>>(
  emptyBackgroundToolCallsAtom,
)

export const callStatus = (call: typeof ToolCallPart.Type, inBackground: ReadonlySet<string>) =>
  call.status === "done" && inBackground.has(call.toolCallId) ? "background" : call.status

export const toolCallsOf = (parts: ReadonlyArray<TurnPart>) =>
  parts.filter((part) => Predicate.isTagged(part, "ToolCall"))

export const hasDoneToolCall = (parts: ReadonlyArray<TurnPart>) =>
  parts.some((part) => Predicate.isTagged(part, "ToolCall") && part.status === "done")

export const useToolCallInBackground = (call: typeof ToolCallPart.Type): boolean => {
  const calls = use(BackgroundToolCalls)

  return useAtomValue(
    call.status === "done" ? calls : emptyBackgroundToolCallsAtom,
    (current) => call.status === "done" && current.has(call.toolCallId),
  )
}

export const useAnyToolCallInBackground = (parts: ReadonlyArray<TurnPart>): boolean => {
  const calls = use(BackgroundToolCalls)
  const active = hasDoneToolCall(parts)

  return useAtomValue(
    active ? calls : emptyBackgroundToolCallsAtom,
    (current) =>
      active &&
      parts.some(
        (part) =>
          Predicate.isTagged(part, "ToolCall") &&
          part.status === "done" &&
          current.has(part.toolCallId),
      ),
  )
}
