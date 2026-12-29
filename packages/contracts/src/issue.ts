import { Option, Predicate, Schema } from "effect"
import { PullRequestRef, sameReference } from "./pullRequest"
import type { ToolCallPart } from "./thread"

const OneLine = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(200),
  Schema.isPattern(/^[^\n]*$/),
)

export const IssueReadyPullRequest = Schema.Struct({
  pullRequest: PullRequestRef,
  head: Schema.String.annotate({
    description:
      "The full head commit you checked, from the revision read_pull_request returned. Don't shorten it.",
  }),
  mergeFinishesIssue: Schema.Boolean.annotate({
    description:
      "Whether merging this PR leaves nothing more to do. If true, Glass marks the Issue Done when that head commit merges and doesn't wake you. Say false when anything waits on the merge, such as a next PR or another Issue, and Glass wakes you when it merges.",
  }),
})

export type IssueReadyPullRequest = typeof IssueReadyPullRequest.Type

export const IssueInProgress = Schema.TaggedStruct("InProgress", {
  ready: Schema.optionalKey(
    IssueReadyPullRequest.annotate({
      description:
        "The Issue's PR you have checked and have nothing to send back on, which the user then sees as ready for them.",
    }),
  ),
})

const Label = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(60),
  Schema.isPattern(/^[^\n]*$/),
)

export const PlanFigure = Schema.Struct({
  mermaid: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(3_000)).annotate({
    description:
      "A small Mermaid diagram of one part of the plan, such as a flowchart of what happens. Keep it to a handful of short labels.",
  }),
  caption: OneLine.annotate({ description: "What the figure shows, in one line." }),
})

export type PlanFigure = typeof PlanFigure.Type

export const PlanLevel = Schema.Literals(["Low", "Medium", "High"])

export type PlanLevel = typeof PlanLevel.Type

export const PlanTradeoff = Schema.Struct({
  quality: Label.check(Schema.isMaxLength(30)).annotate({
    description:
      'A quality the options differ in, worded so that High is always better, such as "Survives a restart".',
  }),
  level: PlanLevel.annotate({ description: "How well the option does on it." }),
  because: Label.annotate({
    description: 'Why, in a few words, such as "a restart loses retries".',
  }),
})

export type PlanTradeoff = typeof PlanTradeoff.Type

export const PlanOption = Schema.Struct({
  label: Label.annotate({
    description:
      'The option in a few words, such as "Retry from a queue". The user\'s answer names it.',
  }),
  why: Schema.optionalKey(OneLine).annotate({
    description:
      "What choosing it means, in one sentence. Omit when the label or the tradeoffs already say it.",
  }),
  recommended: Schema.optionalKey(Schema.Literal(true)).annotate({
    description: "Mark the one option you recommend.",
  }),
  current: Schema.optionalKey(Schema.Literal(true)).annotate({
    description: "Mark the option that keeps things as they are today, if one does.",
  }),
  tradeoffs: Schema.optionalKey(
    Schema.Array(PlanTradeoff).check(Schema.isMinLength(1), Schema.isMaxLength(4)).annotate({
      description:
        "How the option does on the qualities the options trade off, the same qualities in the same order on every option of the question. Glass lines them up in a table. Give them for the question that matters most, and omit them on all options of a small one.",
    }),
  ),
})

export type PlanOption = typeof PlanOption.Type

const qualitiesOf = (option: PlanOption) =>
  (option.tradeoffs ?? []).map(({ quality }) => quality).join("\n")

const allDiffer = (names: ReadonlyArray<string>) =>
  new Set(names.map((name) => name.toLowerCase())).size === names.length

const consistentOptions = Schema.makeFilter(
  ({ options }: { readonly options: ReadonlyArray<PlanOption> }) => {
    if (options.filter((option) => option.recommended).length !== 1)
      return "Mark exactly one option of each question as recommended"

    if (options.filter((option) => option.current).length > 1)
      return "Mark at most one option of each question as current"

    if (!allDiffer(options.map(({ label }) => label)))
      return "Give each option of a question a different label"

    const [first] = options

    if (first !== undefined && options.some((option) => qualitiesOf(option) !== qualitiesOf(first)))
      return "Rate the same qualities in the same order on every option of a question, or none"

    return true
  },
)

export const PlanQuestion = Schema.Struct({
  ask: OneLine.annotate({
    description: 'The question, such as "What happens to a webhook that keeps failing?".',
  }),
  lean: OneLine.annotate({
    description:
      'What you recommend and why, in one sentence, such as "I\'d drop it after a day, because a late webhook helps nobody."',
  }),
  options: Schema.Array(PlanOption).check(Schema.isMinLength(2), Schema.isMaxLength(4)).annotate({
    description:
      "Only options the user would seriously consider: each gains something the others don't and gives something up.",
  }),
  skippable: Schema.optionalKey(Schema.Literal(true)).annotate({
    description:
      "Mark a small question the user may leave unanswered. Your recommended option then goes in the answer as the default.",
  }),
}).check(consistentOptions)

export type PlanQuestion = typeof PlanQuestion.Type

export const PlanDetail = Schema.Struct({
  title: OneLine.annotate({
    description: 'What the section holds, such as "The steps".',
  }),
  markdown: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4_000)),
})

export type PlanDetail = typeof PlanDetail.Type

const consistentQuestions = Schema.makeFilter(
  ({ questions }: { readonly questions: ReadonlyArray<PlanQuestion> }) => {
    if (!allDiffer(questions.map(({ ask }) => ask))) return "Ask each question once"

    if (questions.every((question) => question.skippable))
      return "Leave at least one question the user must answer, not skippable"

    return true
  },
)

export const IssuePlan = Schema.Struct({
  answer: OneLine.annotate({
    description:
      "The plan you recommend, in one sentence the user can act on without reading further.",
  }),
  figures: Schema.optionalKey(
    Schema.Array(PlanFigure)
      .check(Schema.isMaxLength(3))
      .annotate({ description: "Up to three small diagrams, one for each part worth seeing." }),
  ),
  questions: Schema.Array(PlanQuestion)
    .check(Schema.isMinLength(1), Schema.isMaxLength(4))
    .annotate({
      description:
        "What the user must decide, the most important first. The user answers them all together.",
    }),
  details: Schema.optionalKey(
    Schema.Array(PlanDetail).check(Schema.isMaxLength(4)).annotate({
      description:
        "Folded sections for what the user may want to open: the steps, the files it touches, what you settled yourself. Never fold something the user must decide.",
    }),
  ),
}).check(consistentQuestions)

export type IssuePlan = typeof IssuePlan.Type

const needsYou = {
  what: OneLine.annotate({
    description:
      'What the Issue needs from the user, in one line, such as "Pick a name for the setting".',
  }),
  choices: Schema.optionalKey(
    Schema.Array(OneLine).check(Schema.isMinLength(2)).annotate({
      description:
        "For a decision with distinct alternatives, give short replies the user can send to the Lead. Omit for open-ended requests.",
    }),
  ),
}

export const PresentedPlan = Schema.Struct({
  threadId: Schema.String,
  doc: Schema.String,
  plan: IssuePlan,
  presentedAt: Schema.DateTimeUtcFromString,
})

export type PresentedPlan = typeof PresentedPlan.Type

export const IssueNeedsYou = Schema.TaggedStruct("NeedsYou", {
  ...needsYou,
  presented: Schema.optionalKey(PresentedPlan),
})

export const IssueDone = Schema.TaggedStruct("Done", {})

export const IssueStanding = Schema.Union([IssueInProgress, IssueNeedsYou, IssueDone])

export type IssueStanding = typeof IssueStanding.Type

export const LeadSaidStanding = Schema.Union([
  IssueInProgress,
  Schema.TaggedStruct("NeedsYou", needsYou),
  IssueDone,
])

export const planAsked = (
  standing: IssueStanding | { readonly _tag: "Stalled" },
): PresentedPlan | null => (Predicate.isTagged(standing, "NeedsYou") && standing.presented) || null

export const readyAt = (
  standing: IssueStanding,
  pullRequest: PullRequestRef,
  head: string | null | undefined,
): IssueReadyPullRequest | undefined =>
  Predicate.isTagged(standing, "InProgress") &&
  standing.ready !== undefined &&
  standing.ready.head === head &&
  sameReference(standing.ready.pullRequest, pullRequest)
    ? standing.ready
    : undefined

export const IssueTitle = OneLine

export const IssueDescription = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4_000))

export class Issue extends Schema.Class<Issue>("Issue")({
  leadId: Schema.String,
  number: Schema.Int,
  title: IssueTitle,
  description: IssueDescription,
  standing: IssueStanding,
  pullRequests: Schema.Array(PullRequestRef),
  changedAt: Schema.DateTimeUtcFromString,
}) {}

export const PRESENT_PLAN_TOOL = "present_plan"

export const PlanPresented = Schema.Struct({ issue: Issue })

const decodePresented = Schema.decodeUnknownOption(Schema.fromJsonString(PlanPresented))

export interface PlannedIssue {
  readonly number: number
  readonly title: string
  readonly presented: PresentedPlan
}

export const presentedPlanOf = (call: typeof ToolCallPart.Type): PlannedIssue | null => {
  if (call.name !== PRESENT_PLAN_TOOL || call.status !== "done" || call.output === null) return null

  return Option.match(decodePresented(call.output), {
    onNone: () => null,
    onSome: ({ issue: { number, title, standing } }) => {
      const presented = planAsked(standing)

      return presented === null ? null : { number, title, presented }
    },
  })
}
