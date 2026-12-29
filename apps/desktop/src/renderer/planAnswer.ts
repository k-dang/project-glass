import type { IssuePlan, PlannedIssue, PlanOption, PlanQuestion } from "@glass/contracts"

export type PlanPicks = ReadonlyArray<string | undefined>

export const optionsInOrder = ({ options }: PlanQuestion): ReadonlyArray<PlanOption> =>
  options.toSorted(
    (one, other) => Number(other.recommended ?? false) - Number(one.recommended ?? false),
  )

export const questionKey = (question: PlanQuestion) => JSON.stringify(question)

export const unanswered = (plan: IssuePlan, picks: PlanPicks) =>
  plan.questions.findIndex((question, index) => picks[index] === undefined && !question.skippable)

export const planApproval = (
  { number, presented: { doc, plan } }: PlannedIssue,
  picks: PlanPicks,
): string => {
  const answers = plan.questions.map((question, index) => {
    const [recommended] = optionsInOrder(question)

    return `- ${question.ask} ${picks[index] ?? `${recommended?.label} (the plan's default)`}`
  })

  return [`For Issue ${number}, I approve the plan in the Doc ${doc}:`, ...answers].join("\n")
}

export const revisedQuestions = (
  { questions }: IssuePlan,
  earlier: IssuePlan | undefined,
): ReadonlySet<string> => {
  if (earlier === undefined) return new Set()

  const before = new Set(earlier.questions.map(questionKey))

  return new Set(
    questions.flatMap((question) => (before.has(questionKey(question)) ? [] : [question.ask])),
  )
}
