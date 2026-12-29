import type { IssuePlan, PlannedIssue, PlanQuestion } from "@glass/contracts"

export type PlanPicks = ReadonlyArray<string | undefined>

export const questionKey = (question: PlanQuestion) => JSON.stringify(question)

export const unanswered = (plan: IssuePlan, picks: PlanPicks) =>
  plan.questions.findIndex((question, index) => picks[index] === undefined && !question.skippable)

export const planApproval = (
  { number, presented: { doc, plan } }: PlannedIssue,
  picks: PlanPicks,
): string => {
  const answers = plan.questions.map((question, index) => {
    const recommended = question.options.find((option) => option.recommended)

    return `- ${question.ask} ${picks[index] ?? `${recommended?.label} (the plan's default)`}`
  })

  return [`For Issue ${number}, I approve the plan in the Doc ${doc}:`, ...answers].join("\n")
}
