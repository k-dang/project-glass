import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { DecisionQuestion, IssueNeedsYou, NeedsYouIssue } from "@glass/contracts"
import { Exit, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import { decisionMessage, noAnswer, type QuestionAnswer, unanswered } from "./decisionAnswer"
import { issueAskKey, needsYouItemsAtom } from "./needsYou"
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

type GivenAnswers = Readonly<Record<string, QuestionAnswer>>

const issueKey = ({ lead, number }: NeedsYouIssue) => JSON.stringify([lead.id, number])

const answersAtom = Atom.family((key: string) =>
  Atom.writable(
    (get): GivenAnswers => {
      get.subscribe(needsYouItemsAtom, (items) => {
        const stillAsks = items.some(
          (item) =>
            Predicate.isTagged(item, "Issue") &&
            Predicate.isTagged(item.reason, "NeedsYou") &&
            issueKey(item) === key,
        )

        if (!stillAsks) get.setSelf({})
      })

      return {}
    },
    (ctx, given: GivenAnswers) => ctx.setSelf(given),
  ).pipe(Atom.keepAlive),
)

const questionKey = (question: DecisionQuestion) => JSON.stringify(question)

export function useDecisionAnswer(issue: NeedsYouIssue, asked: IssueNeedsYou) {
  const { sending, problem, reply } = useIssueReply(issue)
  const [given, setGiven] = useAtom(answersAtom(issueKey(issue)))

  const answers = asked.decision.questions.map(
    (question) => given[questionKey(question)] ?? noAnswer,
  )

  return {
    answers,
    sending,
    problem,
    ready: !sending && unanswered(asked.decision, answers) === -1,
    change: (question: DecisionQuestion, answer: QuestionAnswer) =>
      setGiven({ ...given, [questionKey(question)]: answer }),
    send: async () => {
      const sent = await reply(decisionMessage(issue.number, asked, answers))

      if (sent) setGiven({})

      return sent
    },
  }
}
