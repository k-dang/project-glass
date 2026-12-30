import type { Decision, DecisionQuestion, IssueNeedsYou } from "@glass/contracts"
import { counted } from "./plural"

export interface QuestionAnswer {
  readonly picked: string | null
  readonly text: string
}

export const noAnswer: QuestionAnswer = { picked: null, text: "" }

const linesOf = ({ picked, text }: QuestionAnswer) =>
  [picked ?? "", text.trim()].filter((line) => line !== "")

const isAnswered = (answer: QuestionAnswer | undefined) =>
  answer !== undefined && linesOf(answer).length > 0

export const unanswered = (
  { questions }: Decision,
  answers: ReadonlyArray<QuestionAnswer>,
): number =>
  questions.findIndex((question, index) => !question.skippable && !isAnswered(answers[index]))

const written = ({ options = [] }: DecisionQuestion, answer: QuestionAnswer = noAnswer) =>
  isAnswered(answer)
    ? linesOf(answer).join("\n").replaceAll("\n", "\n  ")
    : `${options.find((option) => option.recommended)?.label} (the default)`

export const decisionMessage = (
  number: number,
  { decision, doc }: IssueNeedsYou,
  answers: ReadonlyArray<QuestionAnswer>,
): string =>
  [
    doc === undefined
      ? `For Issue ${number}:`
      : `For Issue ${number}, I approve the plan in the Doc ${doc}:`,
    ...decision.questions.map(
      (question, index) => `- ${question.ask} ${written(question, answers[index])}`,
    ),
  ].join("\n")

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
