import { useAtom } from "@effect/atom-react"
import type { AskedQuestion, QuestionReply } from "@glass/contracts"
import { Atom } from "effect/reactivity"

export interface AnswerDraft {
  readonly chosen: ReadonlyArray<ReadonlyArray<string>>
  readonly text: ReadonlyArray<string>
}

const answerDraftAtom = Atom.family((_key: string) =>
  Atom.make<AnswerDraft>({ chosen: [], text: [] }).pipe(Atom.keepAlive),
)

export const useAnswerDraft = (conversation: string, requestId: string) =>
  useAtom(answerDraftAtom(JSON.stringify([conversation, requestId])))

export const freshQuestion = { requestId: "", at: 0, open: true, held: false }

export const shownQuestionAtom = Atom.family((_conversation: string) =>
  Atom.make(freshQuestion).pipe(Atom.keepAlive),
)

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
