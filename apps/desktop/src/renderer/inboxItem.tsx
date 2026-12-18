import {
  harnessDefinitions,
  inputRequestsOf,
  type InputType,
  type InboxGroup,
  type InboxItem,
  type InboxThread,
  type RequestPart,
  TurnFinished,
  type TurnSeen,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, DateTime, Match, Predicate, Schema } from "effect"
import {
  CircleHelp,
  FileDiff,
  ClipboardCheck,
  Hand,
  FileText,
  MessagesSquare,
  PlugZap,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { firstLine } from "./firstLine"
import { fileName } from "./fileName"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { Mark } from "./leadMark"
import { ago } from "./age"
import { turnEndingLooks } from "./status"

export const groupLooks: Record<InboxGroup, { readonly label: string; readonly tone: string }> = {
  waiting: { label: "Waiting on you", tone: "text-muted-foreground" },
  stopped: { label: "Stopped on you", tone: "text-modified" },
}

export const inboxItemKey = (item: InboxItem): string =>
  Match.valueTags(item, {
    Thread: ({ thread }) => `thread:${thread.id}`,
    Issue: ({ lead, number }) => `issue:${lead.id}:${number}`,
    AgentInput: ({ id }) => `ask:${id}`,
    CheckIn: ({ id }) => `check-in:${id}`,
    OutsideAgentRequest: ({ id }) => `outside-agent:${id}`,
    SwarmRecruit: ({ member }) => `swarm-recruit:${member.threadId}`,
    GlobalChat: () => "global",
  })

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

const labels: Record<InputType, string> = {
  question: "Question",
  approval: "Approval",
  review: "Review",
  action: "Action",
}

const icons = { question: CircleHelp, approval: ClipboardCheck, review: FileText, action: Hand }

const requestReason = (part: RequestPart): Reason =>
  Match.valueTags(part, {
    PermissionRequest: () => ({ label: "Permission request", tone: "text-modified" }),
    Question: () => ({ label: "Question", tone: "text-modified" }),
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
      Issue: ({ reason }) => [
        Match.valueTags(reason, {
          NeedsYou: ({ what }) => ({ label: what, tone: "text-modified" }),
          Stalled: () => ({ label: "Stalled", tone: "text-deleted" }),
        }),
      ],
      AgentInput: ({ type }) => [{ label: labels[type], tone: "text-modified" }],
      CheckIn: () => [{ label: "Check-in", tone: "text-modified" }],
      OutsideAgentRequest: () => [{ label: "Outside agent", tone: "text-modified" }],
      SwarmRecruit: () => [{ label: "New swarm agent", tone: "text-modified" }],
      GlobalChat: ({ requests }) => requests.map(requestReason),
    }),
    (a, b) => a.label === b.label,
  )

export function Reasons(props: { item: InboxItem }) {
  const types = new Set(inputRequestsOf(props.item).map(({ type }) => labels[type]))
  const reasons = reasonsOf(props.item).filter(({ label }) => !types.has(label))

  return [...Array.from(types, (label) => ({ label, tone: "text-modified" })), ...reasons].map(
    (reason) => (
      <Badge
        key={reason.label}
        variant="outline"
        className={cn(
          "h-auto max-w-full rounded-sm px-1.5 font-normal whitespace-normal",
          reason.tone,
        )}
      >
        <span className="wrap-anywhere">{reason.label}</span>
      </Badge>
    ),
  )
}

export function ItemIcon(props: { item: InboxItem; className: string }) {
  return Match.valueTags(props.item, {
    Thread: ({ thread }) => (
      <AgentHarnessIcon harness={thread.harness} className={props.className} />
    ),
    Issue: ({ lead }) => <Mark mark={lead.mark} className={props.className} />,
    AgentInput: ({ type }) => {
      const Icon = icons[type]

      return <Icon className={props.className} aria-hidden />
    },
    CheckIn: () => <FileDiff className={props.className} aria-hidden />,
    OutsideAgentRequest: () => <PlugZap className={props.className} aria-hidden />,
    SwarmRecruit: ({ member }) => (
      <AgentHarnessIcon harness={member.harness} className={props.className} />
    ),
    GlobalChat: () => <MessagesSquare className={props.className} aria-hidden />,
  })
}

export const requestsOf = (item: InboxItem): ReadonlyArray<RequestPart> =>
  Match.valueTags(item, {
    Thread: ({ reasons }) =>
      reasons.flatMap((reason) =>
        Match.valueTags(reason, {
          WaitingRequests: ({ requests }) => requests,
          TurnFinished: () => [],
        }),
      ),
    Issue: () => [],
    AgentInput: () => [],
    CheckIn: () => [],
    OutsideAgentRequest: () => [],
    SwarmRecruit: () => [],
    GlobalChat: ({ requests }) => requests,
  })

export const firstPermission = (item: InboxItem) => {
  if (!Predicate.isTagged(item, "Thread")) return null

  const part = requestsOf(item).find(Predicate.isTagged("PermissionRequest"))

  return part ? { threadId: item.thread.id, requestId: part.requestId } : null
}

export const summaryParts = (summary: string | null) => {
  if (summary === null) return null

  const [title = "", ...rest] = summary.split("\n")

  return { title, details: rest.join("\n").trim() }
}

export const titleOf = (item: InboxItem) =>
  Match.valueTags(item, {
    Thread: ({ thread }) => thread.name,
    Issue: ({ title }) => title,
    AgentInput: ({ title }) => title,
    CheckIn: ({ folder, summary }) => summaryParts(summary)?.title ?? fileName(folder),
    OutsideAgentRequest: ({ name }) => `${name} wants to connect`,
    SwarmRecruit: ({ inviter, member }) => `${inviter} wants to start ${member.name}`,
    GlobalChat: () => "Global chat",
  })

export const contextOf = (item: InboxItem) =>
  Match.valueTags(item, {
    Thread: ({ thread }) =>
      `${thread.repository.owner}/${thread.repository.repo} · ${harnessDefinitions[thread.harness].name}`,
    Issue: ({ lead, number }) => `${lead.name} · Issue ${number}`,
    AgentInput: ({ askedBy }) => `Asked by ${askedBy}`,
    CheckIn: ({ askedBy, folder }) => `${folder} · Asked by ${askedBy}`,
    OutsideAgentRequest: ({ redirectHost }) => `Sends the approval to ${redirectHost}`,
    SwarmRecruit: ({ objective }) => firstLine(objective),
    GlobalChat: () => "Glass",
  })

export const previewOf = (item: InboxItem) => {
  const request = requestsOf(item)[0]

  if (Predicate.isTagged(request, "Question")) return request.questions[0]?.question ?? "Question"

  if (Predicate.isTagged(request, "PermissionRequest"))
    return request.inputSummary || request.toolName

  if (Predicate.isTagged(item, "CheckIn"))
    return summaryParts(item.summary)?.details || "Read the changes"

  if (Predicate.isTagged(item, "AgentInput"))
    return (
      item.message ??
      (item.attachments.map((file) => file.name).join(" · ") ||
        item.choices.join(" · ") ||
        "Reply requested")
    )

  if (Predicate.isTagged(item, "SwarmRecruit"))
    return item.member.purpose ?? "Approve or decline the new agent"

  if (Predicate.isTagged(item, "OutsideAgentRequest")) return "Approve or deny connection"

  return reasonsOf(item)
    .map((reason) => reason.label)
    .join(" · ")
}

export const requestKey = (item: InboxItem) =>
  JSON.stringify([
    inboxItemKey(item),
    DateTime.toEpochMillis(item.since),
    ...requestsOf(item).map((r) => r.requestId),
  ])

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
