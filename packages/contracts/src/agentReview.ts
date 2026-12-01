import { Schema } from "effect"
import { acceptedCallInput } from "./thread"
import { Revision } from "./revision"
import { CheckoutRunReason } from "./checkoutRun"
import { DiffSide } from "./comment"
import { AgentRunnerIdentity } from "./engine"
import { TourCodeTarget, type TourState } from "./tour"
import { PullRequestRef } from "./pullRequest"

export const AgentReviewDone = Schema.Struct({
  pullRequest: PullRequestRef,
  writtenAt: Schema.DateTimeUtcFromString,
})

export type AgentReviewDone = typeof AgentReviewDone.Type

export const SuggestedDraft = Schema.Struct({
  path: Schema.String,
  side: DiffSide,
  line: Schema.Int.check(Schema.isGreaterThan(0)),
  body: Schema.Trim.check(Schema.isNonEmpty()),
})

export type SuggestedDraft = typeof SuggestedDraft.Type

export const SUGGEST_DRAFT_TOOL = "suggest_draft"

export const acceptedSuggestedDraftOf = acceptedCallInput(SUGGEST_DRAFT_TOOL, SuggestedDraft)

export const RiskKind = Schema.Literals([
  "data-access",
  "migration",
  "auth",
  "concurrency",
  "public-contract",
])

export type RiskKind = typeof RiskKind.Type

export const Hotspot = Schema.Struct({
  title: Schema.String.annotate({ description: "A short name for the risk." }),
  kind: RiskKind.annotate({
    description:
      "data-access: queries or loading data, such as an N+1 or access in a loop. migration: schema or data migrations, such as one that locks a table. auth: authentication, authorization, or trusting caller input. concurrency: shared state, ordering, races, or state kept per process. public-contract: APIs, config, formats, or signatures others depend on.",
  }),
  place: Schema.NullOr(TourCodeTarget).annotate({
    description:
      "The lines the risk is about, or null when no range of the diff fits. Glass drops a range outside the diff.",
  }),
  why: Schema.String.annotate({
    description:
      "What is wrong or risky and why it matters in this PR, and whether it is blocking (must change before merging) or should fix (worth changing, not a reason to hold the PR).",
  }),
  evidence: Schema.String.annotate({
    description: "The code it rests on, quoted or named exactly, never a generic smell.",
  }),
  check: Schema.String.annotate({ description: "What the reviewer should verify." }),
})

export type Hotspot = typeof Hotspot.Type

export const LowAttentionFile = Schema.Struct({
  path: Schema.String.annotate({ description: "Relative to the checkout root." }),
  reason: Schema.String.annotate({ description: "Why it needs little attention, in a few words." }),
})

export type LowAttentionFile = typeof LowAttentionFile.Type

export const AgentReview = Schema.Struct({
  revision: Revision,
  writtenAt: Schema.DateTimeUtcFromString,
  markdown: Schema.String,
  hotspots: Schema.Array(Hotspot),
  lowAttention: Schema.Array(LowAttentionFile),
  threadId: Schema.String,
})

export type AgentReview = typeof AgentReview.Type

export const ReviewPrompt = Schema.Trimmed.check(Schema.isNonEmpty())

export const defaultReviewPrompt = "Perform a code review."

export class AgentReviewFailure extends Schema.TaggedError<AgentReviewFailure>()(
  "AgentReviewFailure",
  {
    reason: CheckoutRunReason,
    message: Schema.String,
    runner: Schema.NullOr(AgentRunnerIdentity),
  },
) {}

export const AgentReviewState = Schema.Struct({
  review: Schema.NullOr(AgentReview),
  job: Schema.Union([
    Schema.Struct({ status: Schema.Literal("idle") }),
    Schema.Struct({ status: Schema.Literal("waiting") }),
    Schema.Struct({
      status: Schema.Literal("reviewing"),
      startedAt: Schema.Number,
      runner: Schema.NullOr(AgentRunnerIdentity),
    }),
    Schema.Struct({ status: Schema.Literal("finished") }),
    Schema.Struct({ status: Schema.Literal("done") }),
    Schema.Struct({ status: Schema.Literal("failed"), reason: AgentReviewFailure }),
    Schema.Struct({ status: Schema.Literal("cancelled") }),
    Schema.Struct({ status: Schema.Literal("interrupted") }),
  ]),
})

export type AgentReviewState = typeof AgentReviewState.Type

export const splitOpening = (markdown: string) => {
  const end = /\n\s*\n/.exec(markdown)

  return end === null
    ? { opening: markdown, rest: "" }
    : { opening: markdown.slice(0, end.index), rest: markdown.slice(end.index + end[0].length) }
}

type Job = AgentReviewState["job"] | TourState["job"]

export const jobBusy = (job: Job) =>
  job.status === "waiting" || job.status === "reviewing" || job.status === "writing"

export const jobFinished = (job: Job) => job.status === "finished" || job.status === "done"

export const jobFailure = (job: Job): string | null => {
  if (job.status === "failed") return job.reason.message

  return job.status === "interrupted" ? "Glass quit before it finished. Try again." : null
}
