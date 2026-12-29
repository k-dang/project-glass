import type {
  IssuePlan,
  IssueStanding,
  NeedsYouIssue,
  PlanOption,
  PlanQuestion,
} from "@glass/contracts"
import { Predicate } from "effect"

export type PlanPicks = ReadonlyArray<string | undefined>

export interface PlanAnswer {
  readonly picks: PlanPicks
  readonly added: string
}

const LEFT_TO_LEAD = " (your default)"

export const optionsInOrder = ({ options }: PlanQuestion): ReadonlyArray<PlanOption> =>
  options.toSorted(
    (one, other) => Number(other.recommended ?? false) - Number(one.recommended ?? false),
  )

export const planAsked = (standing: IssueStanding | NeedsYouIssue["reason"]) =>
  (Predicate.isTagged(standing, "NeedsYou") && standing.plan) || null

export const unanswered = (plan: IssuePlan, picks: PlanPicks) =>
  plan.questions.findIndex((question, index) => picks[index] === undefined && !question.skippable)

export const issueAnswer = (number: number, text: string) => `For Issue ${number}: ${text}`

export const writePlanAnswer = (
  number: number,
  plan: IssuePlan,
  { picks, added }: PlanAnswer,
): string => {
  const complete = unanswered(plan, picks) === -1

  const lines = plan.questions.flatMap(({ ask, options }, index) => {
    const picked = picks[index]

    if (picked !== undefined) return [`- ${ask} ${picked}`]

    if (!complete) return []

    return options
      .filter(({ recommended }) => recommended)
      .map(({ label }) => `- ${ask} ${label}${LEFT_TO_LEAD}`)
  })

  if (lines.length === 0) return issueAnswer(number, added)

  return [`For Issue ${number}:`, ...lines, ...(added === "" ? [] : ["", added])].join("\n")
}

export const readPlanAnswer = (
  number: number,
  plan: IssuePlan,
  message: string,
): PlanAnswer | null => {
  const heading = `For Issue ${number}:`

  if (!message.startsWith(heading)) return null

  const wordsOnly = { picks: [], added: message.slice(heading.length).trim() }

  if (!message.startsWith(`${heading}\n`)) return wordsOnly

  const [answers = "", ...words] = message.split("\n\n")
  const lines = new Set(answers.split("\n"))

  const picks = plan.questions.map(
    ({ ask, options }) =>
      options.find(
        ({ label }) =>
          lines.has(`- ${ask} ${label}`) || lines.has(`- ${ask} ${label}${LEFT_TO_LEAD}`),
      )?.label,
  )

  return picks.every((pick) => pick === undefined)
    ? wordsOnly
    : { picks, added: words.join("\n\n") }
}
