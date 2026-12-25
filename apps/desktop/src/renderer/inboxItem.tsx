import type { InboxItem, InputType } from "@glass/contracts"
import { DateTime, Match } from "effect"
import { CircleHelp, FileDiff, ClipboardCheck, Hand, FileText, PlugZap } from "lucide-react"
import { answerDraftsAtom, draftKey } from "./answerDraft"
import { ago } from "./age"
import { fileName } from "./fileName"
import { watchedInboxAtom } from "./inboxArea"

export const inboxDraftsAtom = answerDraftsAtom(watchedInboxAtom, ({ id }: InboxItem) => [
  draftKey(id, id),
])

const labels: Record<InputType, string> = {
  question: "Question",
  approval: "Approval",
  review: "Review",
  action: "Action",
}

const icons = { question: CircleHelp, approval: ClipboardCheck, review: FileText, action: Hand }

export const kindOf = (item: InboxItem) =>
  Match.valueTags(item, {
    AgentInput: ({ type }) => labels[type],
    CheckIn: () => "Check-in",
    OutsideAgentRequest: () => "Connection",
  })

export function ItemIcon(props: { item: InboxItem; className: string }) {
  return Match.valueTags(props.item, {
    AgentInput: ({ type }) => {
      const Icon = icons[type]

      return <Icon className={props.className} aria-hidden />
    },
    CheckIn: () => <FileDiff className={props.className} aria-hidden />,
    OutsideAgentRequest: () => <PlugZap className={props.className} aria-hidden />,
  })
}

export const summaryParts = (summary: string | null) => {
  if (summary === null) return null

  const [title = "", ...rest] = summary.split("\n")

  return { title, details: rest.join("\n").trim() }
}

export const titleOf = (item: InboxItem) =>
  Match.valueTags(item, {
    AgentInput: ({ title }) => title,
    CheckIn: ({ folder, summary }) => summaryParts(summary)?.title ?? fileName(folder),
    OutsideAgentRequest: ({ name }) => `${name} wants to connect`,
  })

export const contextOf = (item: InboxItem) =>
  Match.valueTags(item, {
    AgentInput: ({ askedBy }) => `Asked by ${askedBy}`,
    CheckIn: ({ askedBy, folder }) => `${folder} · Asked by ${askedBy}`,
    OutsideAgentRequest: ({ redirectHost }) => `Sends the approval to ${redirectHost}`,
  })

export const previewOf = (item: InboxItem) =>
  Match.valueTags(item, {
    AgentInput: ({ message, attachments, choices }) =>
      message ??
      (attachments.map((file) => file.name).join(" · ") ||
        choices.join(" · ") ||
        "Reply requested"),
    CheckIn: ({ summary }) => summaryParts(summary)?.details || "Read the changes",
    OutsideAgentRequest: () => "Approve or deny connection",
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
