import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  Issue,
  IssueNeedsYou,
  type IssueStanding,
  type Lead,
  type Note,
  referenceKey,
  type Thread,
  type ThreadPullRequest,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Archive, CircleDot, FolderGit2, type LucideIcon } from "lucide-react"
import { type ReactNode, useContext, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { ago, useMinuteClock } from "./age"
import { Mark, MarkPicker } from "./leadMark"
import { leadRequestsAtom, shownIssuesAtom } from "./leadRequests"
import { LeadNotes, useLeadNotes } from "./LeadNotes"
import { LeadText, PreviewToggle } from "./LeadText"
import { usePullRequestLabel } from "./pullRequestLabel"
import { daysBetween } from "./recency"
import { SidePanel } from "./SidePanel"
import { finishedLook, StandingIcon, standingLooksAtom, waitingLook, workingLook } from "./standing"
import { checksLabels, StatusIcon } from "./status"
import { currentPullRequest, isOpen, useThreadPullRequests } from "./ThreadPullRequest"
import {
  changeLeadAtom,
  leadIssuesAtom,
  leadPaneAtom,
  pullRequestsOfThreadAtom,
  removeThread,
  repositoryName,
  type ShownIssue,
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
        <span className="truncate">{repositoryName(thread.checkout?.repository)}</span>
      </span>
    </h1>
  )
}

const issueName = ({ number, title }: Issue) => `Issue ${number}: ${title}`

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

function Group(props: { label: string; count: number; children: ReactNode }) {
  if (props.count === 0) return null

  return (
    <section aria-label={props.label} className="flex flex-col gap-1">
      <h3 className="flex items-center gap-2 rounded-md bg-muted px-2 py-1 text-sm font-medium">
        {props.label}
        <span className="font-normal text-muted-foreground tabular-nums">{props.count}</span>
      </h3>
      {props.children}
    </section>
  )
}

const overviewRow =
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
      className={overviewRow}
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

function PullRequestLine(props: { leadId: string; pullRequest: ThreadPullRequest }) {
  const { ref, title, state } = props.pullRequest
  const label = usePullRequestLabel(props.leadId)(ref)

  return (
    <Link
      to="/reviews/$owner/$repo/$number"
      params={ref}
      aria-label={`${label} ${title}`}
      className={overviewRow}
    >
      {Predicate.isTagged(state, "Open") && (
        <StatusIcon status={checksLabels[state.checks]} className="size-3.5 shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{label}</span>
    </Link>
  )
}

function Retire(props: { thread: Thread }) {
  const { thread } = props
  const navigate = useNavigate()
  const registry = useContext(RegistryContext)
  const [confirming, setConfirming] = useState(false)

  const retireNow = () => {
    setConfirming(false)
    void navigate({ to: "/threads" })
    void removeThread(registry, thread)
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Retire ${thread.name}`}
        onClick={() => setConfirming(true)}
      >
        <Archive aria-hidden />
      </Button>
      <ConfirmationDialog
        open={confirming}
        title={`Retire ${thread.name}?`}
        description={`Glass removes its transcript and ${thread.checkout === null ? "its folder, with any files it left there" : "its copy of the repository, with any work there that isn't pushed"}. The Threads it started stay as they are.`}
        confirmLabel="Retire Lead"
        onConfirm={retireNow}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}

const issueLooks: Record<IssueStanding["_tag"], Look> = {
  NeedsYou: { label: "Needs you", icon: CircleDot, tone: "text-modified" },
  InProgress: { ...workingLook, label: "In progress" },
  Done: { ...finishedLook, label: "Done" },
}

export const useOpenIssue = (leadId: string, openPane?: () => void) => {
  const registry = useContext(RegistryContext)

  return (number: number) => {
    registry.update(leadPaneAtom(leadId), ({ unfoldedIssues }) => ({
      tab: "issues",
      shownIssue: { number },
      unfoldedIssues: new Set([...unfoldedIssues, number]),
    }))
    openPane?.()
  }
}

function IssueSummary(props: { issue: Issue; now: Date; pullRequests?: string }) {
  const { issue, pullRequests } = props
  const look = issueLooks[issue.standing._tag]

  return (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-2">
      <span
        className={cn(
          "font-medium",
          Predicate.isTagged(issue.standing, "Done") && "text-muted-foreground",
        )}
      >
        {issue.title}
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">
        {ago(DateTime.toDateUtc(issue.changedAt), props.now)}
      </span>
      <span className="text-xs text-muted-foreground">
        Issue {issue.number}
        <span className="sr-only">, {look.label}</span>
        {Predicate.isTagged(issue.standing, "NeedsYou") ? (
          <span className={cn("font-medium", look.tone)}> · {issue.standing.what}</span>
        ) : (
          pullRequests && ` · ${pullRequests}`
        )}
      </span>
    </span>
  )
}

function OverviewIssue(props: { issue: Issue; now: Date }) {
  const { issue, now } = props

  return (
    <article
      aria-label={issueName(issue)}
      className="flex flex-col gap-1.5 rounded-md px-2 py-1.5 text-sm"
    >
      <IssueSummary issue={issue} now={now} />
      <IssueThreads leadId={issue.leadId} number={issue.number} className="-mx-2" />
    </article>
  )
}

function DoneIssue(props: { issue: Issue; now: Date }) {
  const { issue, now } = props
  const openIssue = useOpenIssue(issue.leadId)
  const label = usePullRequestLabel(issue.leadId)

  return (
    <article aria-label={issueName(issue)} className={cn(overviewRow, "relative")}>
      <StandingIcon look={issueLooks.Done} />
      <Button
        variant="bare"
        onClick={() => openIssue(issue.number)}
        className="min-w-0 flex-1 truncate text-left font-medium text-muted-foreground outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
      >
        {issue.title}
      </Button>
      {issue.pullRequests.map((ref) => (
        <Link
          key={referenceKey(ref)}
          to="/reviews/$owner/$repo/$number"
          params={ref}
          className="relative shrink-0 rounded-sm text-xs text-muted-foreground tabular-nums underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label(ref)}
        </Link>
      ))}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {ago(DateTime.toDateUtc(issue.changedAt), now)}
      </span>
    </article>
  )
}

const useIssueThreads = (leadId: string, number: number) =>
  Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => []).filter(
    ({ startedBy, issue }) => startedBy === leadId && issue === number,
  )

function IssueFold(props: {
  issue: Issue
  now: Date
  shown: ShownIssue | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { issue, shown } = props
  const look = issueLooks[issue.standing._tag]
  const row = useRef<HTMLDivElement>(null)
  const label = usePullRequestLabel(issue.leadId)

  useEffect(() => {
    if (shown !== null) row.current?.scrollIntoView({ block: "nearest" })
  }, [shown])

  return (
    <Collapsible
      ref={row}
      render={<article />}
      open={props.open}
      onOpenChange={props.onOpenChange}
      aria-label={issueName(issue)}
      aria-current={shown !== null || undefined}
      className="rounded-md text-sm aria-[current]:bg-accent"
    >
      <CollapsibleTrigger className={cn(overviewRow, "items-start")}>
        <StandingIcon look={look} className="mt-0.5 w-4" />
        <IssueSummary
          issue={issue}
          now={props.now}
          pullRequests={issue.pullRequests.map(label).join(", ")}
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1.5 pb-1.5 pl-6">
        <div className="flex items-start gap-2 px-2 text-muted-foreground">
          <div className="min-w-0 flex-1">
            <LeadText text={issue.description} className="text-xs" />
          </div>
          <PreviewToggle />
        </div>
        <IssueThreads leadId={issue.leadId} number={issue.number} />
      </CollapsibleContent>
    </Collapsible>
  )
}

export function IssueThreads(props: { leadId: string; number: number; className?: string }) {
  const lookOf = useAtomValue(standingLooksAtom)
  const threads = useIssueThreads(props.leadId, props.number)

  if (threads.length === 0) return null

  return (
    <ul
      aria-label={`Threads of Issue ${props.number}`}
      className={cn("flex flex-col", props.className)}
    >
      {threads.map((thread) => (
        <li key={thread.id}>
          <ThreadLine thread={thread} look={lookOf(thread.id)} />
        </li>
      ))}
    </ul>
  )
}

interface LeadWork {
  readonly lead: LeadThread
  readonly issues: ReadonlyArray<Issue>
  readonly started: ReadonlyArray<Thread>
  readonly notes: ReadonlyArray<Note>
  readonly now: Date
}

function Overview(props: LeadWork) {
  const { lead, issues, started, now } = props
  const { requests, issues: asked, asks } = useAtomValue(leadRequestsAtom(lead.id))
  const setPane = useAtomSet(leadPaneAtom(lead.id))

  const pullRequestsOf = useAtomValue(pullRequestsOfThreadAtom)
  const open = started.flatMap(({ id }) => pullRequestsOf(id).filter(isOpen))

  const going = issues.filter(
    ({ standing, number }) =>
      Predicate.isTagged(standing, "InProgress") &&
      !asked.some(({ issue }) => issue.number === number),
  )

  const allDone = issues.filter(({ standing }) => Predicate.isTagged(standing, "Done"))

  const done = allDone.filter(
    ({ changedAt }) => daysBetween(DateTime.toDateUtc(changedAt), now) < 7,
  )

  return (
    <>
      <Group label="Needs you" count={asks.length}>
        {asked.map(({ issue, key }) => (
          <OverviewIssue
            key={key}
            issue={Issue.make({
              number: issue.number,
              title: issue.title,
              description: issue.description,
              leadId: lead.id,
              changedAt: issue.since,
              standing: Predicate.isTagged(issue.reason, "NeedsYou")
                ? issue.reason
                : IssueNeedsYou.make({
                    what: issue.reason.review?.closed
                      ? "PR closed without merging"
                      : "Review stalled",
                  }),
              pullRequests: [],
            })}
            now={now}
          />
        ))}
        {requests.map(({ thread, key }) => (
          <ThreadLine key={key} thread={thread} look={waitingLook} />
        ))}
      </Group>
      <Group label="In progress" count={going.length}>
        {going.map((issue) => (
          <OverviewIssue key={issue.number} issue={issue} now={now} />
        ))}
      </Group>
      <Group label="Pull requests" count={open.length}>
        <ul className="flex flex-col">
          {open.map((pullRequest) => (
            <li key={`${pullRequest.threadId}:${referenceKey(pullRequest.ref)}`}>
              <PullRequestLine leadId={lead.id} pullRequest={pullRequest} />
            </li>
          ))}
        </ul>
      </Group>
      <Group label="Done" count={allDone.length}>
        {done.map((issue) => (
          <DoneIssue key={issue.number} issue={issue} now={now} />
        ))}
        {allDone.length > done.length && (
          <Button
            variant="link"
            size="sm"
            className="self-start px-2"
            onClick={() => setPane((pane) => ({ ...pane, tab: "issues", shownIssue: null }))}
          >
            All done Issues
          </Button>
        )}
      </Group>
      {issues.length === 0 && started.length === 0 && (
        <p className="px-2 text-sm text-muted-foreground">
          No Issues yet. Message {lead.name} with what you want done.
        </p>
      )}
    </>
  )
}

function IssuesTab(props: LeadWork) {
  const { lead, issues, now } = props
  const [{ shownIssue, unfoldedIssues }, setPane] = useAtom(leadPaneAtom(lead.id))

  if (issues.length === 0)
    return (
      <p className="px-2 text-sm text-muted-foreground">
        No Issues yet. {lead.name} files one for each piece of work it takes on.
      </p>
    )

  const fold = (number: number, open: boolean) =>
    setPane((pane) => {
      const unfolded = new Set(pane.unfoldedIssues)

      if (open) unfolded.add(number)
      else unfolded.delete(number)

      return { ...pane, unfoldedIssues: unfolded }
    })

  return (
    <ul className="flex flex-col divide-y">
      {issues.map((issue) => (
        <li key={issue.number} className="py-1">
          <IssueFold
            issue={issue}
            now={now}
            shown={issue.number === shownIssue?.number ? shownIssue : null}
            open={unfoldedIssues.has(issue.number)}
            onOpenChange={(open) => fold(issue.number, open)}
          />
        </li>
      ))}
    </ul>
  )
}

function NotesTab(props: LeadWork) {
  return <LeadNotes lead={props.lead} notes={props.notes} />
}

const leadTabs: ReadonlyArray<{
  readonly id: string
  readonly label: string
  readonly Content: (props: LeadWork) => ReactNode
  readonly count?: (work: LeadWork) => number
}> = [
  { id: "overview", label: "Overview", Content: Overview },
  { id: "issues", label: "Issues", Content: IssuesTab },
  {
    id: "notes",
    label: "Notes",
    Content: NotesTab,
    count: ({ notes }) => notes.length,
  },
]

const leadPaneWidthAtom = Atom.make(352).pipe(Atom.keepAlive)

export function LeadPane(props: { lead: LeadThread; onClose: () => void }) {
  const { lead } = props
  const listed = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const [pane, setPane] = useAtom(leadPaneAtom(lead.id))
  const issues = useAtomValue(shownIssuesAtom(lead.id))
  const notes = useLeadNotes(lead.id)
  const now = useMinuteClock()

  const work: LeadWork = {
    lead,
    issues,
    started: listed.filter(({ startedBy }) => startedBy === lead.id),
    notes,
    now,
  }

  return (
    <SidePanel
      name="Lead pane"
      heading="Lead"
      width={leadPaneWidthAtom}
      actions={<Retire thread={lead} />}
      onClose={props.onClose}
    >
      <Tabs
        value={pane.tab}
        onValueChange={(tab: string) => setPane({ ...pane, tab, shownIssue: null })}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="shrink-0 border-b px-5 py-2">
          <TabsList aria-label={`${lead.name}'s work`}>
            {leadTabs.map(({ id, label, count }) => (
              <TabsTrigger key={id} value={id}>
                {label}
                {count !== undefined && (
                  <span className="text-muted-foreground tabular-nums">{count(work)}</span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {leadTabs.map(({ id, Content }) => (
          <TabsContent
            key={id}
            value={id}
            className="flex min-h-0 flex-col gap-4 overflow-y-auto p-3 pb-16"
          >
            <Content {...work} />
          </TabsContent>
        ))}
      </Tabs>
    </SidePanel>
  )
}
