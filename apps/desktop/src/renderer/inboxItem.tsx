import {
  type AgentReviewDone,
  AgentReviewFinished,
  ChecksFailing,
  type InboxGroup,
  type InboxItem,
  type InboxPullRequest,
  type InboxThread,
  type PullRequestReason,
  referenceKey,
  type RequestPart,
  TurnFinished,
  type TurnSeen,
  referenceText,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, DateTime, Match, Predicate, Schema } from "effect"
import {
  CircleHelp,
  FileDiff,
  GitPullRequest,
  MessagesSquare,
  PlugZap,
  Sparkles,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { fileName } from "./fileName"
import { Mark } from "./leadMark"
import { ago } from "./PullRequestRow"
import { turnEndingLooks, warningTone } from "./status"

type Tone = "warning" | "danger" | "review" | "success" | "neutral"

const toneClass: Record<Tone, string> = {
  warning: warningTone,
  danger: "text-deleted",
  review: "text-violet-600 dark:text-violet-400",
  success: "text-added",
  neutral: "text-muted-foreground",
}

export const groupLooks: Record<InboxGroup, { readonly label: string; readonly tone: string }> = {
  stopped: { label: "Stopped on you", tone: warningTone },
  issues: { label: "Your Leads need you", tone: warningTone },
  reviews: { label: "Agent reviews to read", tone: "text-muted-foreground" },
  mine: { label: "Your pull requests", tone: "text-muted-foreground" },
  finished: { label: "Threads that finished", tone: "text-muted-foreground" },
}

export const inboxItemKey = (item: InboxItem): string =>
  Match.valueTags(item, {
    Thread: ({ thread }) => `thread:${thread.id}`,
    Issue: ({ lead, number }) => `issue:${lead.id}:${number}`,
    OutsideQuestion: ({ id }) => `ask:${id}`,
    CheckIn: ({ id }) => `check-in:${id}`,
    OutsideAgentRequest: ({ id }) => `outside-agent:${id}`,
    PullRequest: ({ pullRequest }) => `pr:${referenceKey(pullRequest.ref)}`,
    GlobalChat: () => "global",
  })

export const finishedAgentReviewOf = (item: InboxPullRequest) =>
  item.reasons.find(Schema.is(AgentReviewFinished))

export const failingChecksOf = (item: InboxPullRequest) =>
  item.reasons.find(Schema.is(ChecksFailing))?.failing ?? []

export const reviewDoneOf = (item: InboxPullRequest): AgentReviewDone | null => {
  const review = finishedAgentReviewOf(item)

  return review === undefined
    ? null
    : { pullRequest: item.pullRequest.ref, writtenAt: review.writtenAt }
}

export const turnSeenOf = ({ thread, reasons }: InboxThread): TurnSeen | null => {
  const finished = reasons.find(Schema.is(TurnFinished))

  return finished === undefined ? null : { threadId: thread.id, endedAt: finished.ended.at }
}

export const inboxKeys = ["E", "A"] as const

export interface InboxAction {
  readonly key: (typeof inboxKeys)[number]
  readonly label: string
  readonly run: () => void
}

interface Reason {
  readonly label: string
  readonly tone: string
}

const requestReason = (part: RequestPart): Reason =>
  Match.valueTags(part, {
    PermissionRequest: () => ({ label: "Permission request", tone: toneClass.warning }),
    Question: () => ({ label: "Question", tone: toneClass.warning }),
  })

const pullRequestReason = (reason: PullRequestReason): Reason =>
  Match.valueTags(reason, {
    AgentReviewFinished: () => ({ label: "Agent review finished", tone: toneClass.review }),
    ChangesRequested: () => ({ label: "Changes requested", tone: toneClass.danger }),
    ChecksFailing: () => ({ label: "CI failing", tone: toneClass.danger }),
    AwaitingReply: ({ reviewThreads }) => ({
      label:
        reviewThreads === 1
          ? "1 Review thread awaiting reply"
          : `${reviewThreads} Review threads awaiting reply`,
      tone: toneClass.neutral,
    }),
    ReadyToMerge: () => ({ label: "Ready to merge", tone: toneClass.success }),
  })

const reasonsOf = (item: InboxItem): ReadonlyArray<Reason> =>
  Arr.dedupeWith(
    Match.valueTags(item, {
      Thread: ({ reasons }) =>
        reasons.flatMap((reason) =>
          Match.valueTags(reason, {
            WaitingRequests: ({ requests }) => requests.map(requestReason),
            TurnFinished: ({ ended }) => [turnEndingLooks[ended.ending._tag]],
          }),
        ),
      Issue: ({ lead, reason, merge }) => [
        Match.valueTags(reason, {
          NeedsYou: ({ what }) => ({ label: what, tone: toneClass.warning }),
          Stalled: () => ({ label: "Stalled", tone: toneClass.danger }),
        }),
        ...(merge?.state === "changed"
          ? [{ label: `PR changed since ${lead.name} asked`, tone: warningTone }]
          : []),
      ],
      OutsideQuestion: () => [{ label: "Question", tone: toneClass.warning }],
      CheckIn: () => [{ label: "Check-in", tone: toneClass.warning }],
      OutsideAgentRequest: () => [{ label: "Outside agent", tone: toneClass.warning }],
      PullRequest: ({ reasons, triedBy }) => [
        ...reasons.map(pullRequestReason),
        ...(triedBy.length === 0 ? [] : [{ label: "A Thread tried", tone: toneClass.neutral }]),
      ],
      GlobalChat: ({ requests }) => requests.map(requestReason),
    }),
    (a, b) => a.label === b.label,
  )

export function Reasons(props: { item: InboxItem; wrap?: boolean }) {
  return reasonsOf(props.item).map((reason) => (
    <Badge
      key={reason.label}
      variant="outline"
      title={reason.label}
      className={cn(
        "max-w-full rounded-sm px-1.5 font-normal",
        props.wrap && "h-auto whitespace-normal",
        reason.tone,
      )}
    >
      <span className={props.wrap ? "wrap-anywhere" : "truncate"}>{reason.label}</span>
    </Badge>
  ))
}

export function ItemIcon(props: { item: InboxItem; className: string }) {
  return Match.valueTags(props.item, {
    Thread: () => <Sparkles className={props.className} aria-hidden />,
    Issue: ({ lead }) => <Mark mark={lead.mark} className={props.className} />,
    OutsideQuestion: () => <CircleHelp className={props.className} aria-hidden />,
    CheckIn: () => <FileDiff className={props.className} aria-hidden />,
    OutsideAgentRequest: () => <PlugZap className={props.className} aria-hidden />,
    PullRequest: () => <GitPullRequest className={props.className} aria-hidden />,
    GlobalChat: () => <MessagesSquare className={props.className} aria-hidden />,
  })
}

const requestsOf = (item: InboxItem): ReadonlyArray<RequestPart> =>
  Match.valueTags(item, {
    Thread: ({ reasons }) =>
      reasons.flatMap((reason) =>
        Match.valueTags(reason, {
          WaitingRequests: ({ requests }) => requests,
          TurnFinished: () => [],
        }),
      ),
    Issue: () => [],
    OutsideQuestion: () => [],
    CheckIn: () => [],
    OutsideAgentRequest: () => [],
    PullRequest: () => [],
    GlobalChat: ({ requests }) => requests,
  })

export const firstPermission = (item: InboxItem) =>
  Match.valueTags(item, {
    Thread: (waiting) => {
      const part = requestsOf(waiting).find((request) =>
        Predicate.isTagged(request, "PermissionRequest"),
      )

      return part === undefined ? null : { threadId: waiting.thread.id, requestId: part.requestId }
    },
    Issue: () => null,
    OutsideQuestion: () => null,
    CheckIn: () => null,
    OutsideAgentRequest: () => null,
    PullRequest: () => null,
    GlobalChat: () => null,
  })

export const summaryParts = (summary: string | null) => {
  if (summary === null) return null

  const [title = "", ...rest] = summary.split("\n")

  return { title, details: rest.join("\n").trim() }
}

export const titleOf = (item: InboxItem) =>
  Match.valueTags(item, {
    Thread: ({ thread }) => thread.name,
    Issue: ({ title }) => title,
    OutsideQuestion: ({ question }) => question,
    CheckIn: ({ folder, summary }) => summaryParts(summary)?.title ?? fileName(folder),
    OutsideAgentRequest: ({ name }) => `${name} wants to connect`,
    PullRequest: ({ pullRequest }) => pullRequest.title,
    GlobalChat: () => "Global chat",
  })

export const contextOf = (item: InboxItem) =>
  Match.valueTags(item, {
    Thread: ({ thread }) => `${thread.repository.owner}/${thread.repository.repo}`,
    Issue: ({ lead, number }) => `${lead.name} · Issue ${number}`,
    OutsideQuestion: ({ askedBy }) => `Asked by ${askedBy}`,
    CheckIn: ({ askedBy, folder }) => `${folder} · Asked by ${askedBy}`,
    OutsideAgentRequest: ({ redirectHost }) => `Sends the approval to ${redirectHost}`,
    GlobalChat: () => "",
    PullRequest: ({ pullRequest }) =>
      `${referenceText(pullRequest.ref)}${pullRequest.isDraft ? " · Draft" : ""}`,
  })

export function Waited(props: { since: DateTime.Utc; now: Date }) {
  const since = DateTime.toDateUtc(props.since)

  return (
    <time
      dateTime={since.toISOString()}
      className="shrink-0 text-xs text-muted-foreground tabular-nums"
    >
      <span className="sr-only">waiting </span>
      {ago(since, props.now)}
    </time>
  )
}
