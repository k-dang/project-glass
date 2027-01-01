import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { DecisionQuestion, NeedsYouLeadQuestion } from "@glass/contracts"
import { DateTime, Exit, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import {
  decisionMessage,
  noAnswer,
  onlyAnswer,
  type QuestionAnswer,
  unanswered,
} from "./decisionAnswer"
import { isAboutNoThread, needsYouItemsAtom } from "./needsYou"
import { problemText, settledProblem } from "./problems"

interface Reply {
  readonly message: string
  readonly answer: string | undefined
}

const answerAtom = Atom.family((_askKey: string) =>
  backendRuntime
    .fn(({ item, message, answer }: Reply & { item: NeedsYouLeadQuestion }) =>
      Backend.use((backend) =>
        backend.AnswerLeadQuestion({
          threadId: item.id,
          askedAt: item.question.askedAt,
          messageId: crypto.randomUUID(),
          message,
          ...(answer !== undefined && { answer }),
        }),
      ),
    )
    .pipe(Atom.keepAlive),
)

function useLeadQuestionReply(item: NeedsYouLeadQuestion) {
  const atom = answerAtom(`${item.id} ${DateTime.formatIso(item.question.askedAt)}`)
  const result = useAtomValue(atom)
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const problem = settledProblem(result)

  return {
    sending: result.waiting,
    problem: problem === null ? null : problemText(problem),
    reply: async (reply: Reply) => Exit.isSuccess(await send({ item, ...reply })),
  }
}

type GivenAnswers = Readonly<Record<string, QuestionAnswer>>

const answersAtom = Atom.family((id: string) =>
  Atom.writable(
    (get): GivenAnswers => {
      get.subscribe(needsYouItemsAtom, (items) => {
        const stillAsks = items.some(
          (item) => Predicate.isTagged(item, "LeadQuestion") && item.id === id,
        )

        if (!stillAsks) get.setSelf({})
      })

      return {}
    },
    (ctx, given: GivenAnswers) => ctx.setSelf(given),
  ).pipe(Atom.keepAlive),
)

const questionKey = (question: DecisionQuestion) => JSON.stringify(question)

export function useDecisionAnswer(item: NeedsYouLeadQuestion) {
  const { decision } = item.question
  const { sending, problem, reply } = useLeadQuestionReply(item)
  const [given, setGiven] = useAtom(answersAtom(item.id))

  const answers = decision.questions.map((question) => given[questionKey(question)] ?? noAnswer)

  return {
    answers,
    sending,
    problem,
    ready: !sending && unanswered(decision, answers) === -1,
    change: (question: DecisionQuestion, answer: QuestionAnswer) =>
      setGiven({ ...given, [questionKey(question)]: answer }),
    send: async () => {
      const sent = await reply({
        message: decisionMessage(isAboutNoThread(item) ? null : item.name, item.question, answers),
        answer: onlyAnswer(item.question, answers),
      })

      if (sent) setGiven({})

      return sent
    },
  }
}
