import { Schema } from "effect"
import { PullRequestRef } from "./pullRequest"

const OneLine = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(200),
  Schema.isPattern(/^[^\n]*$/),
)

export const IssueInProgress = Schema.TaggedStruct("InProgress", {})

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
