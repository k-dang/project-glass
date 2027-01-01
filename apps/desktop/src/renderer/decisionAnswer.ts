import type { Decision, DecisionQuestion, LeadQuestion } from "@glass/contracts"
import { writtenAnswer } from "./answerDraft"
import { counted } from "./plural"

export interface QuestionAnswer {
  readonly picked: string | null
  readonly text: string
}

export const noAnswer: QuestionAnswer = { picked: null, text: "" }

const textOf = ({ picked, text }: QuestionAnswer) =>
  writtenAnswer(picked === null ? [] : [picked], text)

export const isAnswered = (answer: QuestionAnswer = noAnswer) => textOf(answer) !== ""

export const unanswered = (
  { questions }: Decision,
  answers: ReadonlyArray<QuestionAnswer>,
): number =>
  questions.findIndex((question, index) => !question.skippable && !isAnswered(answers[index]))

const written = ({ options = [] }: DecisionQuestion, answer: QuestionAnswer = noAnswer) =>
  isAnswered(answer)
    ? textOf(answer).replaceAll("\n", "\n  ")
    : `${options.find((option) => option.recommended)?.label} (the default)`

export const decisionMessage = (
  thread: string | null,
  { decision, planDoc }: LeadQuestion,
  answers: ReadonlyArray<QuestionAnswer>,
): string =>
  [
    ...(planDoc !== undefined
      ? [`I approve the plan in the Doc ${planDoc}:`]
      : thread === null
        ? []
        : [`For "${thread}":`]),
    ...decision.questions.map(
      (question, index) => `- ${question.ask} ${written(question, answers[index])}`,
    ),
  ].join("\n")

export const answersIn = (message: string): string =>
  `\n${message}`
    .split("\n- ")
    .slice(1)
    .map((answered) => answered.replaceAll(/\s+/g, " "))
    .join(" · ")

export const onlyAnswer = (
  { decision, planDoc }: LeadQuestion,
  answers: ReadonlyArray<QuestionAnswer>,
): string | undefined => {
  const [question, ...others] = decision.questions

  return question === undefined || others.length > 0 || planDoc !== undefined
    ? undefined
    : written(question, answers[0])
}

export const answerLabel = ({ planDoc }: LeadQuestion) =>
  planDoc === undefined ? "Answer" : "Approve and build"

export const progress = (decision: Decision, answers: ReadonlyArray<QuestionAnswer>) => {
  const { questions } = decision
  const open = unanswered(decision, answers)

  if (open !== -1)
    return questions.length === 1 ? "Needs your answer" : `Question ${open + 1} needs your answer`

  const given = answers.filter(isAnswered).length

  return [`${given} of ${questions.length} answered`, counted(questions.length - given, "default")]
    .filter((part) => part !== null)
    .join(" · ")
}
