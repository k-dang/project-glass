import { Schema } from "effect"
import { PullRequestRef } from "./pullRequest"
import { Revision } from "./revision"

const OneLine = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(200),
  Schema.isPattern(/^[^\n]*$/),
)

export const IssueMerge = Schema.Struct({
  pullRequest: PullRequestRef.annotate({
    description: "The PR to merge: the Thread's PR of one of the Issue's Threads.",
  }),
  revision: Revision.annotate({
    description: "The PR's base and head commits as you read them, which must be its current ones.",
  }),
})

export type IssueMerge = typeof IssueMerge.Type

export const IssueReview = Schema.Struct({
  ...IssueMerge.fields,
  closed: Schema.optionalKey(Schema.Literal(true)),
})

export type IssueReview = typeof IssueReview.Type

export const IssueInProgress = Schema.TaggedStruct("InProgress", {
  review: Schema.optionalKey(Schema.Struct({ ...IssueReview.fields, pending: Schema.Boolean })),
})

export const IssueNeedsYou = Schema.TaggedStruct("NeedsYou", {
  what: OneLine.annotate({
    description: 'What the Issue needs from the user, in one line, such as "merge #8357".',
  }),
  choices: Schema.optionalKey(
    Schema.Array(OneLine).check(Schema.isMinLength(2)).annotate({
      description:
        "For a decision with distinct alternatives, give short replies the user can send to the Lead. Omit for merges and open-ended requests.",
    }),
  ),
  merge: Schema.optionalKey(
    IssueMerge.annotate({
      description:
        "When what the Issue needs is a merge: the PR and the Revision you read. The user merges it from the Inbox at that Revision.",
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
