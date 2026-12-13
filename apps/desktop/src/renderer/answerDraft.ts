import { createContext, use, useState } from "react"

interface AnswerDraft {
  readonly chosen: ReadonlyArray<ReadonlyArray<string>>
  readonly text: ReadonlyArray<string>
}

export type AnswerDrafts = Map<string, AnswerDraft>

export const draftKey = (conversation: string, requestId: string) =>
  JSON.stringify([conversation, requestId])

export const AnswerDraftsContext = createContext<{
  conversation: string
  drafts: AnswerDrafts
} | null>(null)

export function useAnswerDraft(requestId: string) {
  const context = use(AnswerDraftsContext)
  const key = context ? draftKey(context.conversation, requestId) : requestId
  const drafts = context?.drafts

  const [draft, setDraft] = useState<AnswerDraft>(
    () => drafts?.get(key) ?? { chosen: [], text: [] },
  )

  function update(next: AnswerDraft) {
    drafts?.set(key, next)
    setDraft(next)
  }

  return [draft, update] as const
}

export const writtenAnswer = (chosen: readonly string[], text: string) =>
  [...chosen, text.trim()].join("\n")
