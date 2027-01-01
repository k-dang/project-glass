import { useAtomValue } from "@effect/atom-react"
import { emptyTranscript, SUBAGENT_TOOL, type ToolCallPart, type TurnPart } from "@glass/contracts"
import { Equal, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { createContext, type ReactNode, use } from "react"
import type { TranscriptResult } from "./threadsArea"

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

export const failedSubagents = (parts: ReadonlyArray<TurnPart>) =>
  toolCallsOf(parts).filter(({ name, status }) => name === SUBAGENT_TOOL && status === "failed")
    .length

export const madeByToolsAtom = <Made>(read: (call: typeof ToolCallPart.Type) => Made | null) =>
  Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
    Atom.map(transcript, (result) =>
      Option.getOrElse(AsyncResult.value(result), () => emptyTranscript).turns.flatMap(
        ({ parts }) => toolCallsOf(parts).map(read).filter(Predicate.isNotNull),
      ),
    ).pipe(Atom.withEquality(Equal.equals)),
  )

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
