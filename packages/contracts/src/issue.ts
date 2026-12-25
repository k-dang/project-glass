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
