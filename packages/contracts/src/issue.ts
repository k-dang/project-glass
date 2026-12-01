import { Schema } from "effect"

export const IssueInProgress = Schema.TaggedStruct("InProgress", {})

export const IssueNeedsYou = Schema.TaggedStruct("NeedsYou", {
  what: Schema.Trimmed.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(200),
    Schema.isPattern(/^[^\n]*$/),
  ).annotate({
    description: 'What the Issue needs from the user, in one line, such as "merge #8357".',
  }),
})

export const IssueDone = Schema.TaggedStruct("Done", {})

export const IssueStanding = Schema.Union([IssueInProgress, IssueNeedsYou, IssueDone])

export type IssueStanding = typeof IssueStanding.Type

export const IssueTitle = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(200),
  Schema.isPattern(/^[^\n]*$/),
)

export const IssueDescription = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(4_000),
)

export class Issue extends Schema.Class<Issue>("Issue")({
  leadId: Schema.String,
  number: Schema.Int,
  title: IssueTitle,
  description: IssueDescription,
  standing: IssueStanding,
  changedAt: Schema.DateTimeUtcFromString,
}) {}
