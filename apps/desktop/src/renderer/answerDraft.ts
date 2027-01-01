import type { AskedQuestion, QuestionReply } from "@glass/contracts"
import { AsyncResult, Atom } from "effect/reactivity"
import { createContext, use, useState } from "react"

export interface AnswerDraft {
  readonly chosen: ReadonlyArray<ReadonlyArray<string>>
  readonly text: ReadonlyArray<string>
}

export type AnswerDrafts = Map<string, AnswerDraft>

export const draftKey = (conversation: string, requestId: string) =>
  JSON.stringify([conversation, requestId])

export const answerDraftsAtom = <Item, E>(
  watched: Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<Item>, E>>,
  keysOf: (item: Item) => ReadonlyArray<string>,
) =>
  Atom.make((get) => {
    const drafts: AnswerDrafts = new Map()
    get.subscribe(watched, (status) => {
      if (!AsyncResult.isSuccess(status)) return

      const pending = new Set(status.value.flatMap(keysOf))

      for (const key of drafts.keys()) if (!pending.has(key)) drafts.delete(key)
    })

    return drafts
  }).pipe(Atom.keepAlive)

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
  [...chosen, text.trim()].filter((line) => line !== "").join("\n")

export const repliesIn = (
  questions: ReadonlyArray<AskedQuestion>,
  { chosen, text }: AnswerDraft,
): ReadonlyArray<QuestionReply> =>
  questions.map(({ freeText }, index) => {
    const typed = freeText ? (text[index]?.trim() ?? "") : ""

    return typed === ""
      ? { chosen: chosen[index] ?? [], text: null }
      : { chosen: [], text: writtenAnswer(chosen[index] ?? [], typed) }
  })

export const isReply = ({ chosen, text }: QuestionReply) => chosen.length > 0 || text !== null

export const withEntry = <A>(list: ReadonlyArray<A>, index: number, value: A) => {
  const next = [...list]
  next[index] = value

  return next
}
