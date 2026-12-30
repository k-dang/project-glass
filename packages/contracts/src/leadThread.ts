import { Option, Predicate, Schema } from "effect"
import { Decision } from "./decision"
import { PullRequestRef, sameReference } from "./pullRequest"
import type { Thread, ToolCallPart } from "./thread"

export const ReadyPullRequest = Schema.Struct({
  pullRequest: PullRequestRef,
  head: Schema.String.annotate({
    description:
      "The full head commit you checked, from the revision read_pull_request returned. Don't shorten it.",
  }),
})

export type ReadyPullRequest = typeof ReadyPullRequest.Type

export const LeadThreadOpen = Schema.TaggedStruct("Open", {
  ready: Schema.optionalKey(
    ReadyPullRequest.annotate({
      description:
        "The Thread's PR you have checked and have nothing to send back on, which the user then sees as ready for them.",
    }),
  ),
})

export const LeadThreadNeedsYou = Schema.TaggedStruct("NeedsYou", {
  decision: Decision,
  askedAt: Schema.DateTimeUtcFromString,
  planDoc: Schema.optionalKey(Schema.String),
  changed: Schema.optionalKey(Schema.Array(Schema.String)),
})

export type LeadThreadNeedsYou = typeof LeadThreadNeedsYou.Type

export const LeadThreadClosed = Schema.TaggedStruct("Closed", {})

export const LeadThreadStanding = Schema.Union([
  LeadThreadOpen,
  LeadThreadNeedsYou,
  LeadThreadClosed,
])

export type LeadThreadStanding = typeof LeadThreadStanding.Type

export const LeadAsks = Schema.TaggedStruct("NeedsYou", {
  decision: Decision.annotate({ description: "What the user must decide or answer." }),
})

export const LeadSaidStanding = Schema.Union([LeadThreadOpen, LeadAsks, LeadThreadClosed])

export type LeadSaidStanding = typeof LeadSaidStanding.Type

export const readyAt = (
  standing: LeadThreadStanding,
  pullRequest: PullRequestRef,
  head: string | null | undefined,
): ReadyPullRequest | undefined =>
  Predicate.isTagged(standing, "Open") &&
  standing.ready !== undefined &&
  standing.ready.head === head &&
  sameReference(standing.ready.pullRequest, pullRequest)
    ? standing.ready
    : undefined

export const ThreadTask = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4_000))

export class LeadThread extends Schema.Class<LeadThread>("LeadThread")({
  id: Schema.String,
  leadId: Schema.String,
  unstarted: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      task: ThreadTask,
      waitsFor: Schema.NullOr(Schema.String),
    }),
  ),
  standing: LeadThreadStanding,
  changedAt: Schema.DateTimeUtcFromString,
}) {}

export const isClosed = ({ standing }: Pick<LeadThread, "standing">) =>
  Predicate.isTagged(standing, "Closed")

export const leadThreadName = (
  { id, unstarted }: LeadThread,
  threads: ReadonlyArray<Pick<Thread, "id" | "name">>,
) => unstarted?.name ?? threads.find((thread) => thread.id === id)?.name ?? id

export const awaitedBy = (
  { unstarted }: LeadThread,
  all: ReadonlyArray<LeadThread>,
): LeadThread | undefined => all.find((one) => one.id === unstarted?.waitsFor && !isClosed(one))

export const PRESENT_PLAN_TOOL = "present_plan"

export const PresentedPlan = Schema.Struct({
  threadId: Schema.String,
  asked: LeadThreadNeedsYou,
})

export type PresentedPlan = typeof PresentedPlan.Type

const decodePresented = Schema.decodeUnknownOption(Schema.fromJsonString(PresentedPlan))

export const presentedPlanOf = (call: typeof ToolCallPart.Type): PresentedPlan | null =>
  call.name === PRESENT_PLAN_TOOL && call.status === "done"
    ? Option.getOrNull(decodePresented(call.output))
    : null
