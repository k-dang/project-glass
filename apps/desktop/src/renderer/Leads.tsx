import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { Issue, type Lead, type Thread, workplaceOf } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { FolderGit2, type LucideIcon } from "lucide-react"
import { Mark, MarkPicker } from "./leadMark"
import { usePullRequestLabel } from "./pullRequestLabel"
import { StandingIcon, standingLooksAtom } from "./standing"
import { currentPullRequest, useThreadPullRequests } from "./ThreadPullRequest"
import {
  changeLeadAtom,
  leadIssuesAtom,
  leadPlaceAtom,
  repositoryName,
  threadsAtom,
} from "./threadsArea"

interface Look {
  readonly label: string
  readonly icon: LucideIcon
  readonly tone: string
}

export type LeadThread = Thread & { readonly lead: Lead }

export const isLead = (thread: Thread): thread is LeadThread => thread.lead !== null

export function LeadTitle(props: { thread: LeadThread }) {
  const { thread } = props
  const { lead } = thread
  const change = useAtomSet(changeLeadAtom(thread.id))

  return (
    <h1 className="flex min-w-0 items-center gap-2">
      <MarkPicker
        mark={lead.mark}
        label={`Change ${thread.name}'s mark`}
        onChange={(mark) => change({ ...lead, mark })}
      />
      <span className="truncate font-medium">{thread.name}</span>
      <span className="flex min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground">
        <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{repositoryName(workplaceOf(thread))}</span>
      </span>
    </h1>
  )
}

export const issueName = ({ number, title }: Issue) => `Issue ${number}: ${title}`

export function StartedByLead(props: { lead: LeadThread; issue: number | null }) {
  const { lead } = props
  const issue = useAtomValue(leadIssuesAtom(lead.id)).find(({ number }) => number === props.issue)

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: lead.id }}
      className="flex min-w-0 shrink items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Mark mark={lead.lead.mark} className="size-4" />
      <span className="truncate">
        {lead.name}
        {issue !== undefined && ` · ${issueName(issue)}`}
      </span>
    </Link>
  )
}

export const leadRow =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"

function ThreadLine(props: { thread: Thread; look: Look }) {
  const pullRequests = useThreadPullRequests(props.thread.id)
  const current = currentPullRequest(pullRequests)
  const label = usePullRequestLabel(props.thread.startedBy)

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: props.thread.id }}
      aria-label={`${props.thread.name}, ${props.look.label}`}
      className={leadRow}
    >
      <StandingIcon look={props.look} />
      <span className="min-w-0 flex-1 truncate">{props.thread.name}</span>
      {current !== undefined && (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {label(current.ref)}
          {pullRequests.length > 1 && ` +${pullRequests.length - 1}`}
        </span>
      )}
    </Link>
  )
}

export const useOpenIssue = (leadId: string, openPane?: () => void) => {
  const show = useAtomSet(leadPlaceAtom(leadId))

  return (issue: number) => {
    show({ page: "issues", issue })
    openPane?.()
  }
}

export function ThreadLines(props: { label: string; threads: ReadonlyArray<Thread> }) {
  const lookOf = useAtomValue(standingLooksAtom)

  return (
    <ul aria-label={props.label} className="flex flex-col">
      {props.threads.map((thread) => (
        <li key={thread.id}>
          <ThreadLine thread={thread} look={lookOf(thread.id)} />
        </li>
      ))}
    </ul>
  )
}

export const issueThreadsLabel = (number: number) => `Threads of Issue ${number}`

export function IssueThreads(props: { leadId: string; number: number }) {
  const { leadId, number } = props

  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => []).filter(
    ({ startedBy, issue }) => startedBy === leadId && issue === number,
  )

  return threads.length > 0 && <ThreadLines label={issueThreadsLabel(number)} threads={threads} />
}
