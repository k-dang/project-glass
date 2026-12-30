import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { DecisionQuestion, IssueNeedsYou, NeedsYouIssue } from "@glass/contracts"
import { Exit } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import { decisionMessage, noAnswer, type QuestionAnswer, unanswered } from "./decisionAnswer"
import { issueAskKey } from "./needsYou"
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

const answersAtom = Atom.family((_issue: string) =>
  Atom.make<Readonly<Record<string, QuestionAnswer>>>({}).pipe(Atom.keepAlive),
)

const questionKey = (question: DecisionQuestion) => JSON.stringify(question)

export function useDecisionAnswer(issue: NeedsYouIssue, asked: IssueNeedsYou) {
  const { sending, problem, reply } = useIssueReply(issue)
  const [given, setGiven] = useAtom(answersAtom(JSON.stringify([issue.lead.id, issue.number])))

  const answers = asked.decision.questions.map(
    (question) => given[questionKey(question)] ?? noAnswer,
  )

  return {
    answers,
    sending,
    problem,
    ready: !sending && unanswered(asked.decision, answers) === -1,
    change: (question: DecisionQuestion, answer: QuestionAnswer) =>
      setGiven((before) => ({ ...before, [questionKey(question)]: answer })),
    send: async () => {
      const sent = await reply(decisionMessage(issue.number, asked, answers))

      if (sent) setGiven({})

      return sent
    },
  }
}
