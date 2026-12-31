import { Schema } from "effect"
import { ConnectionError } from "./connection"
import { LineReviewThread, OutdatedReviewThread, ReactionGroup, TimelineItem } from "./comment"
import type { SavedDescription } from "./description"
import { Draft } from "./draft"
import { MergeAction, MergeUnderWay } from "./merge"
import { repositoryKey } from "./followedRepository"
import { Revision } from "./revision"

const GRAPHQL_INT_MAX = 2 ** 31 - 1

export class PullRequestRef extends Schema.Class<PullRequestRef>("PullRequestRef")({
  owner: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]+$/)),
  repo: Schema.String.check(Schema.isPattern(/^[\w.-]+$/)),
  number: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(GRAPHQL_INT_MAX)),
}) {}

export const referenceKey = (ref: PullRequestRef) => `${repositoryKey(ref)}#${ref.number}`

export const sameReference = (a: PullRequestRef, b: PullRequestRef) =>
  referenceKey(a) === referenceKey(b)

export const referenceText = ({ owner, repo, number }: PullRequestRef) =>
  `${owner}/${repo}#${number}`

export const PullRequestState = Schema.Literals(["draft", "open", "closed", "merged"])

export type PullRequestState = typeof PullRequestState.Type

export const Checks = Schema.Literals(["passing", "failing", "running", "unavailable"])

export type Checks = typeof Checks.Type

export const Approval = Schema.Literals(["approved", "changes-requested", "review-required"])

export type Approval = typeof Approval.Type

export const ReviewerState = Schema.Literals(["approved", "changes-requested", "requested"])

export type ReviewerState = typeof ReviewerState.Type

export class Reviewer extends Schema.Class<Reviewer>("Reviewer")({
  name: Schema.String,
  state: ReviewerState,
}) {}

export const CheckState = Schema.Literals(["passed", "failed", "running", "skipped"])

export type CheckState = typeof CheckState.Type

export class Check extends Schema.Class<Check>("Check")({
  name: Schema.String,
  state: CheckState,
  url: Schema.NullOr(Schema.String),
}) {}

export const Mergeable = Schema.Literals(["mergeable", "behind", "conflicting", "checking"])

export type Mergeable = typeof Mergeable.Type

export const requestedReviewerNames = (reviewers: ReadonlyArray<Reviewer>) =>
  reviewers.flatMap(({ state, name }) => (state === "requested" ? [name] : [])).toSorted()

export class PullRequestStatus extends Schema.Class<PullRequestStatus>("PullRequestStatus")({
  state: PullRequestState,
  approval: Schema.NullOr(Approval),
  reviewers: Schema.Array(Reviewer),
  checks: Schema.Array(Check),
  mergeable: Mergeable,
  mergeAction: Schema.NullOr(MergeAction),
  mergeUnderWay: Schema.NullOr(MergeUnderWay),
}) {}

export class PullRequest extends Schema.Class<PullRequest>("PullRequest")({
  id: Schema.String,
  ref: PullRequestRef,
  url: Schema.String,
  title: Schema.String,
  author: Schema.String,
  baseBranch: Schema.String,
  headBranch: Schema.String,
  description: Schema.String,
  descriptionHtml: Schema.String,
  descriptionReactions: Schema.Array(ReactionGroup),
  viewerIsAuthor: Schema.Boolean,
  viewerCanUpdate: Schema.Boolean,
  ...PullRequestStatus.fields,
}) {}

export const withStatus = (pullRequest: PullRequest, status: PullRequestStatus) =>
  // oxlint-disable-next-line typescript/no-misused-spread -- PullRequest is its own fields plus PullRequestStatus's.
  new PullRequest({ ...pullRequest, ...status })

export const withDescription = (
  pullRequest: PullRequest,
  { description, descriptionHtml }: SavedDescription,
) =>
  // oxlint-disable-next-line typescript/no-misused-spread -- PullRequest's own fields, two of them replaced.
  new PullRequest({ ...pullRequest, description, descriptionHtml })

export const ChangeType = Schema.Literals(["added", "modified", "deleted", "renamed"])

export type ChangeType = typeof ChangeType.Type

export const TextPatch = Schema.TaggedStruct("TextPatch", { hunks: Schema.String })

export const BinaryFile = Schema.TaggedStruct("BinaryFile", {})

export const PatchTooLarge = Schema.TaggedStruct("PatchTooLarge", {})

export const EmptyFile = Schema.TaggedStruct("EmptyFile", {})

export const NoTextChanges = Schema.TaggedStruct("NoTextChanges", {})

export const FilePatch = Schema.Union([
  TextPatch,
  BinaryFile,
  PatchTooLarge,
  EmptyFile,
  NoTextChanges,
])

export type FilePatch = typeof FilePatch.Type

export class ChangedFile extends Schema.Class<ChangedFile>("ChangedFile")({
  path: Schema.String,
  previousPath: Schema.NullOr(Schema.String),
  changeType: ChangeType,
  additions: Schema.Int,
  deletions: Schema.Int,
  patch: FilePatch,
}) {}

export class Viewer extends Schema.Class<Viewer>("Viewer")({
  login: Schema.String,
}) {}

export class PullRequestWorkspace extends Schema.Class<PullRequestWorkspace>(
  "PullRequestWorkspace",
)({
  viewer: Viewer,
  pullRequest: PullRequest,
  revision: Revision,
  updatedAt: Schema.DateTimeUtcFromString,
  files: Schema.Array(ChangedFile),
  viewedPaths: Schema.Array(Schema.String),
  lineReviewThreads: Schema.Array(LineReviewThread),
  outdatedReviewThreads: Schema.Array(OutdatedReviewThread),
  timeline: Schema.Array(TimelineItem),
  drafts: Schema.Array(Draft),
}) {}

export class PullRequestNotFound extends Schema.TaggedError<PullRequestNotFound>()(
  "PullRequestNotFound",
  { ref: PullRequestRef },
) {}

export class PullRequestAccessDenied extends Schema.TaggedError<PullRequestAccessDenied>()(
  "PullRequestAccessDenied",
  { ref: PullRequestRef, message: Schema.String },
) {}

export const LoadPullRequestError = Schema.Union([
  PullRequestNotFound,
  PullRequestAccessDenied,
  ConnectionError,
])

export type LoadPullRequestError = typeof LoadPullRequestError.Type
