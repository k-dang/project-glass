import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type Issue,
  type Note,
  type PullRequestRef,
  referenceKey,
  type Thread,
  type ThreadPullRequestState,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  CircleDot,
  GitPullRequest,
  type LucideIcon,
  MessagesSquare,
  NotebookText,
} from "lucide-react"
import { type ReactNode, useContext, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { ago, useMinuteClock } from "./age"
import {
  askOf,
  type GroupedIssue,
  groupedIssuesAtom,
  type IssueGroup,
  leadRequestsAtom,
  pickedRequestAtom,
  requestsOpenAtom,
  shownIssuesAtom,
} from "./leadRequests"
import { LeadNotes, useLeadNotes } from "./LeadNotes"
import { LeadText, PreviewToggle } from "./LeadText"
import { issueName, issueThreadsLabel, type LeadThread, leadRow, ThreadLines } from "./Leads"
import { usePreloadOnHover } from "./preloadPullRequest"
import { usePullRequestLabel } from "./pullRequestLabel"
import { SidePanel } from "./SidePanel"
import {
  finishedLook,
  isBusy,
  requestNames,
  StandingIcon,
  standingsAtom,
  waitingLook,
  workingLook,
} from "./standing"
import type { StatusLabel } from "./status"
import { isOpen, pullRequestStatus, PullRequestStatusIcon } from "./ThreadPullRequest"
import {
  type LeadPage,
  type LeadPlace,
  leadPlaceAtom,
  pullRequestsOfThreadAtom,
  removeThread,
  threadsAtom,
} from "./threadsArea"

interface LeadWork {
  readonly lead: LeadThread
  readonly issues: ReadonlyArray<Issue>
  readonly started: ReadonlyArray<Thread>
  readonly notes: ReadonlyArray<Note>
  readonly now: Date
  readonly show: (place: LeadPlace) => void
}

const issueLooks: Record<IssueGroup, StatusLabel> = {
  "Needs you": { label: "Needs you", icon: CircleDot, tone: "text-modified" },
  "In progress": { ...workingLook, label: "In progress" },
  Done: { ...finishedLook, label: "Done" },
}

const issueGroups: ReadonlyArray<IssueGroup> = ["Needs you", "In progress", "Done"]

interface LeadPullRequest {
  readonly ref: PullRequestRef
  readonly title: string
  readonly state: ThreadPullRequestState | null
}

type PullRequestsOf = (threadId: string) => ReadonlyArray<LeadPullRequest>

const leadPullRequests = (
  pullRequestsOf: PullRequestsOf,
  issues: ReadonlyArray<Issue>,
  threads: ReadonlyArray<Thread>,
): ReadonlyArray<LeadPullRequest> => {
  const known = threads.flatMap(({ id }) => pullRequestsOf(id))

  const kept = issues.flatMap(({ pullRequests, title }) =>
    pullRequests.map((ref) => ({ ref, title, state: null })),
  )

  const unique = new Map<string, LeadPullRequest>(
    [...kept, ...known].map((one) => [referenceKey(one.ref), one]),
  )

  return Array.from(unique.values())
}

function PullRequestIcon(props: { state: ThreadPullRequestState | null; className: string }) {
  return props.state === null ? (
    <GitPullRequest aria-hidden className={cn("text-muted-foreground", props.className)} />
  ) : (
    <PullRequestStatusIcon state={props.state} className={props.className} />
  )
}

function PullRequestLine(props: { pullRequest: LeadPullRequest; name: string }) {
  const { ref, title, state } = props.pullRequest
  const preloadOnHover = usePreloadOnHover(ref)

  return (
    <Link
      to="/reviews/$owner/$repo/$number"
      params={ref}
      aria-label={`${props.name} ${title}${state === null ? "" : `, ${pullRequestStatus(state).label}`}`}
      className={leadRow}
      {...preloadOnHover}
    >
      <PullRequestIcon state={state} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{props.name}</span>
    </Link>
  )
}

function PullRequestLines(props: {
  leadId: string
  label: string
  pullRequests: ReadonlyArray<LeadPullRequest>
}) {
  const nameOf = usePullRequestLabel(props.leadId)

  return (
    <ul aria-label={props.label} className="flex flex-col">
      {props.pullRequests.map((pullRequest) => (
        <li key={referenceKey(pullRequest.ref)}>
          <PullRequestLine pullRequest={pullRequest} name={nameOf(pullRequest.ref)} />
        </li>
      ))}
    </ul>
  )
}

function Group(props: { label: string; count?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={props.label} className="flex flex-col gap-1">
      <div className="flex min-h-7 items-center gap-2 rounded-md bg-muted px-2 text-sm">
        <h3 className="font-medium">{props.label}</h3>
        {props.count !== undefined && (
          <span className="text-muted-foreground tabular-nums">{props.count}</span>
        )}
        {props.action}
      </div>
      <ul className="flex flex-col">{props.children}</ul>
    </section>
  )
}

function TwoLines(props: { title: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{props.title}</span>
      <span className="truncate text-xs text-muted-foreground">{props.children}</span>
    </span>
  )
}

function NeedsYou(props: LeadWork & { titleOf: (issue: number | null) => string | undefined }) {
  const { lead } = props
  const { requests, issues, asks } = useAtomValue(leadRequestsAtom(lead.id))
  const [picked, pick] = useAtom(pickedRequestAtom(lead.id))
  const setRequestsOpen = useAtomSet(requestsOpenAtom(lead.id))

  if (asks.length === 0) return null

  const waiting = [
    ...requests.map(({ key, thread, part }) => ({
      key,
      title: thread.name,
      what: requestNames[part._tag],
      about: props.titleOf(thread.issue),
    })),
    ...issues.map(({ key, issue }) => ({
      key,
      title: issue.title,
      what: askOf(issue),
      about: `Issue ${issue.number}`,
    })),
  ]

  return (
    <Group label="Needs you" count={asks.length}>
      {waiting.map(({ key, title, what, about }) => (
        <li key={key}>
          <Button
            variant="bare"
            aria-current={key === picked || undefined}
            className={cn(leadRow, "items-start aria-current:bg-accent")}
            onClick={() => {
              pick(key)
              setRequestsOpen(true)
            }}
          >
            <StandingIcon look={waitingLook} className="mt-0.5" />
            <TwoLines title={title}>
              <span className="font-medium text-modified">{what}</span>
              {about !== undefined && ` · ${about}`}
            </TwoLines>
          </Button>
        </li>
      ))}
    </Group>
  )
}

function Home(props: LeadWork) {
  const { lead, issues, started, notes, show } = props
  const { asks } = useAtomValue(leadRequestsAtom(lead.id))
  const standingOf = useAtomValue(standingsAtom)
  const pullRequestsOf = useAtomValue(pullRequestsOfThreadAtom)
  const pullRequests = leadPullRequests(pullRequestsOf, issues, started)
  const working = started.filter(({ id }) => isBusy(standingOf(id)))
  const titleOf = (number: number | null) => issues.find((issue) => issue.number === number)?.title

  const counts: Record<LeadPage, string> = {
    issues: `${issues.filter(({ standing }) => !Predicate.isTagged(standing, "Done")).length} open`,
    pullRequests: `${pullRequests.filter(isOpen).length} open`,
    threads: String(started.length),
    notes: String(notes.length),
  }

  return (
    <>
      <NeedsYou {...props} titleOf={titleOf} />
      {working.length > 0 && (
        <Group
          label="Working"
          count={working.length}
          action={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="All Threads"
              className="ml-auto"
              onClick={() => show({ page: "threads" })}
            >
              <ArrowUpRight aria-hidden />
            </Button>
          }
        >
          {working.map((thread) => (
            <li key={thread.id}>
              <Link
                to="/threads/$threadId"
                params={{ threadId: thread.id }}
                className={cn(leadRow, "items-start")}
              >
                <StandingIcon look={workingLook} className="mt-0.5" />
                <TwoLines title={thread.name}>{titleOf(thread.issue)}</TwoLines>
              </Link>
            </li>
          ))}
        </Group>
      )}
      {asks.length === 0 && working.length === 0 && (
        <Empty>
          {issues.length === 0 && started.length === 0
            ? `No Issues yet. Message ${lead.name} with what you want done.`
            : "Nothing needs you and nothing is running."}
        </Empty>
      )}
      <Group label="More">
        {pageOrder.map((page) => {
          const { label, icon: Icon } = leadPages[page]

          return (
            <li key={page}>
              <Button variant="bare" className={leadRow} onClick={() => show({ page })}>
                <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="flex-1 font-medium">{label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{counts[page]}</span>
              </Button>
            </li>
          )
        })}
      </Group>
    </>
  )
}

function IssueRow(
  props: LeadWork & { grouped: GroupedIssue; nameOf: (ref: PullRequestRef) => string },
) {
  const { started, now, show, grouped, nameOf } = props
  const { issue, group, ask } = grouped
  const pullRequestsOf = useAtomValue(pullRequestsOfThreadAtom)

  const pullRequests = leadPullRequests(
    pullRequestsOf,
    [issue],
    started.filter((thread) => thread.issue === issue.number),
  )

  return (
    <Button
      variant="bare"
      className={cn(leadRow, "items-start")}
      onClick={() => show({ page: "issues", issue: issue.number })}
    >
      <StandingIcon look={issueLooks[group]} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("font-medium", group === "Done" && "text-muted-foreground")}>
          {issue.title}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums">
          <span>Issue {issue.number}</span>
          {ask !== null && <span className="font-medium text-modified">{ask}</span>}
          {pullRequests.map(({ ref, state }) => (
            <span key={referenceKey(ref)} className="flex items-center gap-1">
              <PullRequestIcon state={state} className="size-3 shrink-0" />
              {nameOf(ref)}
            </span>
          ))}
        </span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {ago(DateTime.toDateUtc(issue.changedAt), now)}
      </span>
    </Button>
  )
}

function Empty(props: { children: ReactNode }) {
  return <p className="px-2 text-sm text-muted-foreground">{props.children}</p>
}

function IssuesPage(props: LeadWork) {
  const grouped = useAtomValue(groupedIssuesAtom(props.lead.id))
  const nameOf = usePullRequestLabel(props.lead.id)

  if (grouped.length === 0)
    return (
      <Empty>No Issues yet. {props.lead.name} files one for each piece of work it takes on.</Empty>
    )

  return issueGroups.map((group) => {
    const listed = grouped.filter((one) => one.group === group)

    return (
      listed.length > 0 && (
        <Group key={group} label={group} count={listed.length}>
          {listed.map((one) => (
            <li key={one.issue.number}>
              <IssueRow {...props} grouped={one} nameOf={nameOf} />
            </li>
          ))}
        </Group>
      )
    )
  })
}

function PullRequestsPage({ lead, issues, started }: LeadWork) {
  const all = leadPullRequests(useAtomValue(pullRequestsOfThreadAtom), issues, started)

  if (all.length === 0) return <Empty>No pull requests yet.</Empty>

  return (
    <PullRequestLines
      leadId={lead.id}
      label="Pull requests"
      pullRequests={[...all.filter(isOpen), ...all.filter((one) => !isOpen(one))]}
    />
  )
}

function ThreadsPage({ started }: LeadWork) {
  return started.length === 0 ? (
    <Empty>No Threads yet.</Empty>
  ) : (
    <ThreadLines label="Threads" threads={started} />
  )
}

const leadPages: Record<
  LeadPage,
  {
    readonly label: string
    readonly icon: LucideIcon
    readonly Content: (props: LeadWork) => ReactNode
  }
> = {
  issues: { label: "Issues", icon: CircleDot, Content: IssuesPage },
  pullRequests: { label: "Pull requests", icon: GitPullRequest, Content: PullRequestsPage },
  threads: { label: "Threads", icon: MessagesSquare, Content: ThreadsPage },
  notes: { label: "Notes", icon: NotebookText, Content: LeadNotes },
}

const pageOrder: ReadonlyArray<LeadPage> = ["issues", "pullRequests", "threads", "notes"]

function Part(props: { label: string; children: ReactNode }) {
  return (
    <section aria-label={props.label} className="flex flex-col gap-1">
      <h4 className="px-2 text-xs font-medium text-muted-foreground">{props.label}</h4>
      {props.children}
    </section>
  )
}

function IssueContent(props: LeadWork & { grouped: GroupedIssue; place: LeadPlace }) {
  const { lead, started, place } = props
  const { issue, group, ask } = props.grouped
  const look = issueLooks[group]
  const threads = started.filter((thread) => thread.issue === issue.number)
  const pullRequests = leadPullRequests(useAtomValue(pullRequestsOfThreadAtom), [issue], threads)
  const title = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (place.page === "issues") title.current?.scrollIntoView({ block: "nearest" })
  }, [place])

  return (
    <article aria-label={issueName(issue)} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2 px-2 pt-1">
        <h3 ref={title} className="text-base font-medium text-balance break-words">
          {issue.title}
        </h3>
        <p className={cn("flex items-start gap-1.5 text-xs font-medium", look.tone)}>
          <StandingIcon look={look} />
          {ask === null ? group : `${group} · ${ask}`}
        </p>
        <div className="flex items-start gap-2 text-muted-foreground">
          <div className="min-w-0 flex-1">
            <LeadText text={issue.description} className="text-sm" />
          </div>
          <PreviewToggle />
        </div>
      </div>
      {pullRequests.length > 0 && (
        <Part label="Pull requests">
          <PullRequestLines
            leadId={lead.id}
            label={`Pull requests of Issue ${issue.number}`}
            pullRequests={pullRequests}
          />
        </Part>
      )}
      {threads.length > 0 && (
        <Part label="Threads">
          <ThreadLines label={issueThreadsLabel(issue.number)} threads={threads} />
        </Part>
      )}
    </article>
  )
}

function Page(props: {
  back: string
  onBack: () => void
  title: string
  detail?: string
  children: ReactNode
}) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Back to ${props.back}`}
          onClick={props.onBack}
        >
          <ArrowLeft aria-hidden />
          {props.back}
        </Button>
        <h3 className="text-sm font-medium">{props.title}</h3>
        {props.detail !== undefined && (
          <span className="ml-auto pr-2 text-xs text-muted-foreground tabular-nums">
            {props.detail}
          </span>
        )}
      </div>
      <div className={pageBody}>{props.children}</div>
    </>
  )
}

const pageBody = "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 pb-16"

function LeadPlaceView(props: LeadWork & { place: LeadPlace }) {
  const { place, lead, now, show } = props
  const grouped = useAtomValue(groupedIssuesAtom(lead.id))

  if (place.page === "home")
    return (
      <div className={pageBody}>
        <Home {...props} />
      </div>
    )

  const shown =
    place.page === "issues" ? grouped.find(({ issue }) => issue.number === place.issue) : undefined

  if (shown !== undefined)
    return (
      <Page
        key={shown.issue.number}
        back="Issues"
        onBack={() => show({ page: "issues" })}
        title={`Issue ${shown.issue.number}`}
        detail={ago(DateTime.toDateUtc(shown.issue.changedAt), now)}
      >
        <IssueContent {...props} grouped={shown} />
      </Page>
    )

  const { label, Content } = leadPages[place.page]

  return (
    <Page key={place.page} back="Home" onBack={() => show({ page: "home" })} title={label}>
      <Content {...props} />
    </Page>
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

const leadPaneWidthAtom = Atom.make(352).pipe(Atom.keepAlive)

export function LeadPane(props: { lead: LeadThread; onClose: () => void }) {
  const { lead } = props
  const listed = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const [place, setPlace] = useAtom(leadPlaceAtom(lead.id))
  const issues = useAtomValue(shownIssuesAtom(lead.id))
  const notes = useLeadNotes(lead.id)
  const now = useMinuteClock()
  const body = useRef<HTMLDivElement>(null)

  const show = (next: LeadPlace) => {
    setPlace(next)
    body.current?.focus()
  }

  return (
    <SidePanel
      name="Lead pane"
      heading="Lead"
      width={leadPaneWidthAtom}
      actions={<Retire thread={lead} />}
      onClose={props.onClose}
    >
      <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <LeadPlaceView
          place={place}
          lead={lead}
          issues={issues}
          started={listed.filter(({ startedBy }) => startedBy === lead.id)}
          notes={notes}
          now={now}
          show={show}
        />
      </div>
    </SidePanel>
  )
}
