import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { DecisionQuestion, LeadThreadNeedsYou, NeedsYouLeadThread } from "@glass/contracts"
import { Exit, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import { decisionMessage, noAnswer, type QuestionAnswer, unanswered } from "./decisionAnswer"
import { leadThreadAskKey, needsYouItemsAtom } from "./needsYou"
import { problemText, settledProblem } from "./problems"

const answerAtom = Atom.family((_askKey: string) =>
  backendRuntime
    .fn(({ item, message }: { item: NeedsYouLeadThread; message: string }) =>
      Backend.use((backend) =>
        backend.AnswerLeadThread({
          threadId: item.id,
          askedAt: item.since,
          messageId: crypto.randomUUID(),
          message,
        }),
      ),
    )
    .pipe(Atom.keepAlive),
)

export function useLeadThreadReply(item: NeedsYouLeadThread) {
  const atom = answerAtom(leadThreadAskKey(item))
  const result = useAtomValue(atom)
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const problem = settledProblem(result)

  return {
    sending: result.waiting,
    problem: problem === null ? null : problemText(problem),
    reply: async (message: string) => Exit.isSuccess(await send({ item, message })),
  }
}

type GivenAnswers = Readonly<Record<string, QuestionAnswer>>

const answersAtom = Atom.family((id: string) =>
  Atom.writable(
    (get): GivenAnswers => {
      get.subscribe(needsYouItemsAtom, (items) => {
        const stillAsks = items.some(
          (item) =>
            Predicate.isTagged(item, "LeadThread") &&
            Predicate.isTagged(item.reason, "NeedsYou") &&
            item.id === id,
        )

        if (!stillAsks) get.setSelf({})
      })

      return {}
    },
    (ctx, given: GivenAnswers) => ctx.setSelf(given),
  ).pipe(Atom.keepAlive),
)

const questionKey = (question: DecisionQuestion) => JSON.stringify(question)

export function useDecisionAnswer(item: NeedsYouLeadThread, asked: LeadThreadNeedsYou) {
  const { sending, problem, reply } = useLeadThreadReply(item)
  const [given, setGiven] = useAtom(answersAtom(item.id))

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
      const sent = await reply(decisionMessage(item.name, asked, answers))

      if (sent) setGiven({})

      return sent
    },
  }
}
