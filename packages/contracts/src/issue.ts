import { Option, Predicate, Schema } from "effect"
import { Decision, OneLine } from "./decision"
import { PullRequestRef, sameReference } from "./pullRequest"
import type { ToolCallPart } from "./thread"

export const IssueReadyPullRequest = Schema.Struct({
  pullRequest: PullRequestRef,
  head: Schema.String.annotate({
    description:
      "The full head commit you checked, from the revision read_pull_request returned. Don't shorten it.",
  }),
  mergeFinishesIssue: Schema.Boolean.annotate({
    description:
      "Whether merging this PR leaves nothing more to do. If true, Glass marks the Issue Done when that head commit merges and doesn't wake you. Say false when this Issue has more to do after the merge, such as a next PR, and Glass wakes you when it merges. Another Issue that waits for this one is no reason to say false: name this one in its waitsFor.",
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
  waitsFor: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "The number of another Issue of yours that must be Done before this one can go on. The user sees what it waits for, and Glass tells you when a merge finishes that Issue.",
    }),
  ),
})

export const IssueNeedsYou = Schema.TaggedStruct("NeedsYou", {
  threadId: Schema.String,
  decision: Decision,
  askedAt: Schema.DateTimeUtcFromString,
  planDoc: Schema.optionalKey(Schema.String),
  changed: Schema.optionalKey(Schema.Array(Schema.String)),
})

export type IssueNeedsYou = typeof IssueNeedsYou.Type

export const IssueDone = Schema.TaggedStruct("Done", {})

export const IssueStanding = Schema.Union([IssueInProgress, IssueNeedsYou, IssueDone])

export type IssueStanding = typeof IssueStanding.Type

export const LeadAsks = Schema.TaggedStruct("NeedsYou", {
  decision: Decision.annotate({ description: "What the user must decide or answer." }),
})

export const LeadSaidStanding = Schema.Union([IssueInProgress, LeadAsks, IssueDone])

export type LeadSaidStanding = typeof LeadSaidStanding.Type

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

export const awaitedBy = (
  { leadId, standing }: Issue,
  issues: ReadonlyArray<Issue>,
): Issue | undefined =>
  Predicate.isTagged(standing, "InProgress")
    ? issues.find(
        (other) =>
          other.leadId === leadId &&
          other.number === standing.waitsFor &&
          !Predicate.isTagged(other.standing, "Done"),
      )
    : undefined

export const PRESENT_PLAN_TOOL = "present_plan"

export const PlannedIssue = Schema.Struct({
  number: Schema.Int,
  title: IssueTitle,
  asked: IssueNeedsYou,
})

export type PlannedIssue = typeof PlannedIssue.Type

const decodePlanned = Schema.decodeUnknownOption(Schema.fromJsonString(PlannedIssue))

export const presentedPlanOf = (call: typeof ToolCallPart.Type): PlannedIssue | null =>
  call.name === PRESENT_PLAN_TOOL && call.status === "done"
    ? Option.getOrNull(decodePlanned(call.output))
    : null
