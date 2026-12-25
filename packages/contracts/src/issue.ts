import { Predicate, Schema } from "effect"
import { PullRequestRef, sameReference } from "./pullRequest"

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

export const PlanTradeoff = Schema.Struct({
  quality: Label.check(Schema.isMaxLength(30)).annotate({
    description: 'A quality the options differ in, such as "Survives a restart".',
  }),
  score: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })).annotate({
    description: "How well the option does on it, from 1 to 5.",
  }),
})

export type PlanTradeoff = typeof PlanTradeoff.Type

export const PlanOption = Schema.Struct({
  label: Label.annotate({
    description:
      'The option in a few words, such as "Retry from a queue". The user replies with it.',
  }),
  why: OneLine.annotate({ description: "What choosing it means, in one sentence." }),
  recommended: Schema.optionalKey(Schema.Literal(true)).annotate({
    description: "Mark the one option you recommend.",
  }),
  tradeoffs: Schema.optionalKey(
    Schema.Array(PlanTradeoff).check(Schema.isMinLength(1), Schema.isMaxLength(4)).annotate({
      description:
        "Scores for the qualities the options trade off, the same qualities in the same order on every option. Omit on all options when they don't trade off qualities.",
    }),
  ),
})

export type PlanOption = typeof PlanOption.Type

export const PlanDetail = Schema.Struct({
  title: OneLine.annotate({
    description: 'What the section holds, such as "What the Thread will do".',
  }),
  markdown: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4_000)),
})

export type PlanDetail = typeof PlanDetail.Type

const qualitiesOf = (option: PlanOption) =>
  (option.tradeoffs ?? []).map(({ quality }) => quality).join("\n")

const consistentPlan = Schema.makeFilter(
  ({ options }: { readonly options: ReadonlyArray<PlanOption> }) => {
    if (options.filter((option) => option.recommended).length !== 1)
      return "Mark exactly one option as recommended"

    if (new Set(options.map(({ label }) => label.toLowerCase())).size !== options.length)
      return "Give each option a different label"

    const [first] = options

    if (first !== undefined && options.some((option) => qualitiesOf(option) !== qualitiesOf(first)))
      return "Score the same qualities in the same order on every option, or none"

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
  options: Schema.Array(PlanOption).check(Schema.isMinLength(2), Schema.isMaxLength(4)),
  details: Schema.optionalKey(
    Schema.Array(PlanDetail).check(Schema.isMaxLength(4)).annotate({
      description:
        "Folded sections for what the user may want to open: the steps, what you didn't decide, the files it touches.",
    }),
  ),
}).check(consistentPlan)

export type IssuePlan = typeof IssuePlan.Type

export const IssueNeedsYou = Schema.TaggedStruct("NeedsYou", {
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
  plan: Schema.optionalKey(
    IssuePlan.annotate({
      description:
        "When the user must choose how work goes before it starts: the plan you recommend, its options and what to read. Leave out choices when you give a plan.",
    }),
  ),
})

export const IssueDone = Schema.TaggedStruct("Done", {})

export const IssueStanding = Schema.Union([IssueInProgress, IssueNeedsYou, IssueDone])

export type IssueStanding = typeof IssueStanding.Type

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
