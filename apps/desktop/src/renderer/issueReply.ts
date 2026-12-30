import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { DecisionQuestion, IssueNeedsYou, NeedsYouIssue } from "@glass/contracts"
import { Exit } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import { decisionMessage, noAnswer, type QuestionAnswer, unanswered } from "./decisionAnswer"
import { issueAskKey, needsYouDraftsAtom, needsYouItemsAtom, questionDraftKey } from "./needsYou"
import { problemText, settledProblem } from "./problems"

const answerIssueAtom = Atom.family((_askKey: string) =>
  backendRuntime
    .fn(({ issue, message }: { issue: NeedsYouIssue; message: string }) =>
      Backend.use((backend) =>
        backend.AnswerIssue({
          leadId: issue.lead.id,
          number: issue.number,
          askedAt: issue.since,
          messageId: crypto.randomUUID(),
          message,
        }),
      ),
    )
    .pipe(Atom.keepAlive),
)

export function useIssueReply(issue: NeedsYouIssue) {
  const atom = answerIssueAtom(issueAskKey(issue))
  const result = useAtomValue(atom)
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const problem = settledProblem(result)

  return {
    sending: result.waiting,
    problem: problem === null ? null : problemText(problem),
    reply: async (message: string) => Exit.isSuccess(await send({ issue, message })),
  }
}

const draftEditsAtom = Atom.make(0).pipe(Atom.keepAlive)

const currentDraftsAtom = Atom.make((get) => {
  get(draftEditsAtom)
  get(needsYouItemsAtom)

  return new Map(get(needsYouDraftsAtom))
})

export function useDecisionAnswer(issue: NeedsYouIssue, asked: IssueNeedsYou) {
  const { sending, problem, reply } = useIssueReply(issue)
  const drafts = useAtomValue(needsYouDraftsAtom)
  const current = useAtomValue(currentDraftsAtom)
  const bump = useAtomSet(draftEditsAtom)
  const { questions } = asked.decision
  const keyOf = (question: DecisionQuestion) => questionDraftKey(issue, question)

  const answers = questions.map((question): QuestionAnswer => {
    const draft = current.get(keyOf(question))

    return draft === undefined
      ? noAnswer
      : { picked: draft.chosen[0]?.[0] ?? null, text: draft.text[0] ?? "" }
  })

  return {
    answers,
    sending,
    problem,
    ready: !sending && unanswered(asked.decision, answers) === -1,
    change: (question: DecisionQuestion, { picked, text }: QuestionAnswer) => {
      drafts.set(keyOf(question), { chosen: picked === null ? [] : [[picked]], text: [text] })
      bump((n) => n + 1)
    },
    send: async () => {
      const sent = await reply(decisionMessage(issue.number, asked, answers))

      if (sent) {
        for (const question of questions) drafts.delete(keyOf(question))

        bump((n) => n + 1)
      }

      return sent
    },
  }
}
