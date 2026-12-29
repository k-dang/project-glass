import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type Issue,
  type Note,
  type PullRequestRef,
  referenceKey,
  type Thread,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { TabsIndicator, TabsList, TabsTab } from "@ui-sdk/react/tabs"
import { cn } from "cn"
import { DateTime, Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Archive, CircleDot, GitPullRequest, House } from "lucide-react"
import { type MouseEvent, type ReactNode, useContext, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TooltipHint } from "@/components/ui/tooltip"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { ago, useMinuteClock } from "./age"
import {
  type GroupedIssue,
  groupedIssuesAtom,
  type IssueGroup,
  leadRequestsAtom,
  pickedRequestAtom,
  minimisedAtom,
} from "./leadRequests"
import { type LeadPullRequest, leadPullRequestsAtom, readyLook } from "./leadPullRequests"
import { LeadNotes, useLeadNotes } from "./LeadNotes"
import { issueName, type LeadThread, leadRow, ThreadLines } from "./Leads"
import { planAsked } from "./planAnswer"
import { usePreloadOnHover } from "./preloadPullRequest"
import { IssueSteps, ResultRow, useResultsToLookAt } from "./Results"
import { usePullRequestLabel } from "./pullRequestLabel"
import { Sought, soughtAtom } from "./sought"
import {
  finishedLook,
  isBusy,
  issueLook,
  requestNames,
  stalledLook,
  StandingIcon,
  standingsAtom,
  waitingLook,
  workingLook,
} from "./standing"
import { StatusIcon, type StatusLabel } from "./status"
import { isOpen } from "./ThreadPullRequest"
import {
  leadIssuesAtom,
  type LeadPage,
  type LeadPlace,
  leadPlaceAtom,
  removeThread,
  threadsAtom,
} from "./threadsArea"
import { ThreadMarkdown } from "./TurnParts"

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
  Stalled: stalledLook,
  "In progress": { ...workingLook, label: "In progress" },
  Done: { ...finishedLook, label: "Done" },
}

const issueGroups: ReadonlyArray<IssueGroup> = ["Needs you", "Stalled", "In progress", "Done"]

function PullRequestIcon(props: { status: StatusLabel | null; className: string }) {
  return props.status === null ? (
    <GitPullRequest aria-hidden className={cn("text-muted-foreground", props.className)} />
  ) : (
    <StatusIcon status={props.status} className={props.className} />
  )
}

function PullRequestLine(props: { pullRequest: LeadPullRequest; name: string }) {
  const { ref, title, status } = props.pullRequest
  const preloadOnHover = usePreloadOnHover(ref)

  return (
    <Link
      to="/reviews/$owner/$repo/$number"
      params={ref}
      aria-label={`${props.name} ${title}${status === null ? "" : `, ${status.label}`}`}
      className={cn(leadRow, "items-start")}
      {...preloadOnHover}
    >
      <PullRequestIcon status={status} className="mt-0.5 size-3.5 shrink-0" />
      <TwoLines title={title}>
        {status !== null && (
          <span className={cn(status === readyLook && ["font-medium", status.tone])}>
            {status.label}
          </span>
        )}
      </TwoLines>
      <span className="shrink-0 text-xs/5 text-muted-foreground tabular-nums">{props.name}</span>
    </Link>
  )
}

function PullRequestItems(props: { leadId: string; pullRequests: ReadonlyArray<LeadPullRequest> }) {
  const nameOf = usePullRequestLabel(props.leadId)

  return props.pullRequests.map((pullRequest) => (
    <li key={referenceKey(pullRequest.ref)}>
      <PullRequestLine pullRequest={pullRequest} name={nameOf(pullRequest.ref)} />
    </li>
  ))
}

function Group(props: { label: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={props.label} className="flex flex-col gap-1">
      <div className="flex min-h-7 items-center gap-2 rounded-md bg-muted px-2 text-sm">
        <h3 className="font-medium">{props.label}</h3>
        <span className="text-muted-foreground tabular-nums">{props.count}</span>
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
  const setMinimised = useAtomSet(minimisedAtom(lead.id))
  const seek = useAtomSet(soughtAtom(lead.id))

  if (asks.length === 0) return null

  const openDock = () => setMinimised(false)

  const rows = [
    ...requests.map(({ key, thread, part }) => ({
      key,
      look: { ...waitingLook, label: requestNames[part._tag] },
      title: thread.name,
      about: props.titleOf(thread.issue),
      show: openDock,
    })),
    ...issues.map(({ key, issue }) => ({
      key,
      look: issueLook(issue.reason),
      title: issue.title,
      about: `Issue ${issue.number}`,
      show:
        planAsked(issue.reason) === null
          ? openDock
          : () => seek(Sought.Plan({ issue: issue.number })),
    })),
  ]

  return (
    <Group label="Needs you" count={asks.length}>
      {rows.map(({ key, look, title, about, show }) => (
        <li key={key}>
          <Button
            variant="bare"
            aria-current={key === picked || undefined}
            className={cn(leadRow, "items-start aria-current:bg-accent")}
            onClick={() => {
              pick(key)
              show()
            }}
          >
            <StandingIcon look={look} className="mt-0.5" />
            <TwoLines title={title}>
              <span className={cn("font-medium", look.tone)}>{look.label}</span>
              {about !== undefined && ` · ${about}`}
            </TwoLines>
          </Button>
        </li>
      ))}
    </Group>
  )
}

function Home(
  props: LeadWork & {
    openPullRequests: ReadonlyArray<LeadPullRequest>
    working: ReadonlyArray<Thread>
  },
) {
  const { lead, issues, started, show, openPullRequests, working } = props
  const { asks } = useAtomValue(leadRequestsAtom(lead.id))
  const titleOf = (number: number | null) => issues.find((issue) => issue.number === number)?.title
  const navigate = useNavigate()

  const results = useResultsToLookAt(started)

  const quiet =
    asks.length === 0 &&
    results.length === 0 &&
    openPullRequests.length === 0 &&
    working.length === 0

  return (
    <>
      <NeedsYou {...props} titleOf={titleOf} />
      {results.length > 0 && (
        <Group label="Results to look at" count={results.length}>
          {results.map((result) => (
            <li key={result.thread.id}>
              <ResultRow
                result={result}
                onOpen={() =>
                  result.thread.issue === null || !result.onIssuePage
                    ? void navigate({
                        to: "/threads/$threadId",
                        params: { threadId: result.thread.id },
                      })
                    : show({ page: "issues", issue: result.thread.issue })
                }
              />
            </li>
          ))}
        </Group>
      )}
      {openPullRequests.length > 0 && (
        <Group label="Pull requests" count={openPullRequests.length}>
          <PullRequestItems leadId={lead.id} pullRequests={openPullRequests} />
        </Group>
      )}
      {working.length > 0 && (
        <Group label="Working" count={working.length}>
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
      {quiet && (
        <Empty>
          {issues.length === 0 && started.length === 0
            ? `No Issues yet. Message ${lead.name} with what you want done.`
            : "Nothing needs you and nothing is running."}
        </Empty>
      )}
      <Retire thread={lead} />
    </>
  )
}

function IssueRow(
  props: LeadWork & { grouped: GroupedIssue; nameOf: (ref: PullRequestRef) => string },
) {
  const { started, now, show, grouped, nameOf } = props
  const { issue, group, ask } = grouped

  const pullRequests = useAtomValue(leadPullRequestsAtom)(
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
          {pullRequests.map(({ ref, status }) => (
            <span key={referenceKey(ref)} className="flex items-center gap-1">
              <PullRequestIcon status={status} className="size-3 shrink-0" />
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
  const all = useAtomValue(leadPullRequestsAtom)(issues, started)

  if (all.length === 0) return <Empty>No pull requests yet.</Empty>

  return (
    <ul aria-label="Pull requests" className="flex flex-col">
      <PullRequestItems leadId={lead.id} pullRequests={all} />
    </ul>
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
  { readonly label: string; readonly Content: (props: LeadWork) => ReactNode }
> = {
  issues: { label: "Issues", Content: IssuesPage },
  pullRequests: { label: "Pull requests", Content: PullRequestsPage },
  threads: { label: "Threads", Content: ThreadsPage },
  notes: { label: "Notes", Content: LeadNotes },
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
  const { lead, started, now, place, show } = props
  const { issue, group, ask } = props.grouped
  const look = issueLooks[group]
  const threads = started.filter((thread) => thread.issue === issue.number)
  const pullRequests = useAtomValue(leadPullRequestsAtom)([issue], threads)
  const top = useRef<HTMLDivElement>(null)
  const standingOf = useAtomValue(standingsAtom)

  useEffect(() => {
    if (place.page === "issues") top.current?.scrollIntoView({ block: "nearest" })
  }, [place])

  return (
    <article aria-label={issueName(issue)} className="flex flex-col gap-5">
      <div ref={top} className="flex scroll-mt-3 flex-col gap-2 px-2">
        <Button
          variant="bare"
          className="self-start rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => show({ page: "issues" })}
        >
          All Issues
        </Button>
        <h3 className="text-base font-medium text-balance break-words">{issue.title}</h3>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground tabular-nums">
          <StandingIcon look={look} />
          <span>
            <span className={cn("font-medium", look.tone)}>
              {ask === null ? group : `${group} · ${ask}`}
            </span>
            {` · Issue ${issue.number} · ${ago(DateTime.toDateUtc(issue.changedAt), now)}`}
          </span>
        </p>
      </div>
      <IssueSteps
        threads={threads}
        working={threads.some(({ id }) => isBusy(standingOf(id)))}
        asked={
          <div className="text-muted-foreground">
            <ThreadMarkdown text={issue.description} leadText />
          </div>
        }
      />
      {pullRequests.length > 0 && (
        <Part label="Pull requests">
          <ul aria-label={`Pull requests of Issue ${issue.number}`} className="flex flex-col">
            <PullRequestItems leadId={lead.id} pullRequests={pullRequests} />
          </ul>
        </Part>
      )}
      {threads.length > 0 && (
        <Part label="Threads">
          <ThreadLines label={`Threads of Issue ${issue.number}`} threads={threads} />
        </Part>
      )}
    </article>
  )
}

const pageTab =
  "flex h-full shrink-0 cursor-pointer items-center gap-1 rounded-sm @max-[25rem]:gap-0.75 px-(--tab-inset) text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-selected:text-foreground"

function PageTabs(props: {
  place: LeadPlace
  counts: Record<LeadPage, number>
  onOpen: (place: LeadPlace) => void
}) {
  const { place, counts, onOpen } = props
  const [slidTo, setSlidTo] = useState<LeadPlace | null>(null)

  const pressOpens = (next: LeadPlace) => (event: MouseEvent) => {
    const byPointer = event.detail > 0
    onOpen(next)

    if (byPointer) setSlidTo(next)
  }

  return (
    <TabsList
      aria-label="Lead pages"
      className="relative no-scrollbar flex h-9 shrink-0 gap-0.5 overflow-x-auto border-b px-2 [--tab-inset:--spacing(2)] @max-[25rem]:gap-0 @max-[25rem]:pr-0 @max-[25rem]:pl-1 @max-[25rem]:[--tab-inset:--spacing(1)]"
    >
      <TooltipHint content="Home" side="bottom">
        <TabsTab
          value="home"
          aria-label="Home"
          className={pageTab}
          onClick={pressOpens({ page: "home" })}
        >
          <House aria-hidden className="size-3.5" />
        </TabsTab>
      </TooltipHint>
      {pageOrder.map((page) => (
        <TabsTab
          key={page}
          value={page}
          className={cn(pageTab, "group/page-tab")}
          onClick={pressOpens({ page })}
        >
          <span
            data-label={leadPages[page].label}
            className="flex flex-col group-aria-selected/page-tab:font-medium after:invisible after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-label)]"
          >
            {leadPages[page].label}
          </span>{" "}
          {counts[page] > 0 && (
            <span className="text-muted-foreground tabular-nums">{counts[page]}</span>
          )}
        </TabsTab>
      ))}
      <TabsIndicator
        onTransitionEnd={() => setSlidTo(null)}
        className={cn(
          "pointer-events-none absolute bottom-0 left-0 h-0.5 w-px origin-left transform-[translateX(calc(var(--active-tab-left)+var(--tab-inset)))_scaleX(calc((var(--active-tab-width)-2*var(--tab-inset))/1px))] bg-foreground",
          slidTo === place &&
            "transition-transform duration-180 ease-in-out motion-reduce:transition-none",
        )}
      />
    </TabsList>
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
        variant="bare"
        className={cn(leadRow, "mt-auto text-muted-foreground hover:text-foreground")}
        title="Removes this Lead and its transcript"
        onClick={() => setConfirming(true)}
      >
        <Archive aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">Retire {thread.name}</span>
      </Button>
      <ConfirmationDialog
        open={confirming}
        title={`Retire ${thread.name}?`}
        description={`Glass removes its transcript and ${removedWith(thread)}. The Threads it started stay as they are.`}
        confirmLabel="Retire Lead"
        onConfirm={retireNow}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}

const removedWith = ({ checkout, usersFolder }: Thread) => {
  if (usersFolder !== null) return `leaves ${usersFolder.path} as it is`

  return checkout === null
    ? "its folder, with any files it left there"
    : "its copy of the repository, with any work there that isn't pushed"
}

export function LeadPane(props: { lead: LeadThread }) {
  const { lead } = props
  const listed = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const [place, setPlace] = useAtom(leadPlaceAtom(lead.id))
  const issues = useAtomValue(leadIssuesAtom(lead.id))
  const grouped = useAtomValue(groupedIssuesAtom(lead.id))
  const notes = useLeadNotes(lead.id)
  const standingOf = useAtomValue(standingsAtom)
  const started = listed.filter(({ startedBy }) => startedBy === lead.id)
  const working = started.filter(({ id }) => isBusy(standingOf(id)))
  const openPullRequests = useAtomValue(leadPullRequestsAtom)(issues, started).filter(isOpen)
  const now = useMinuteClock()
  const body = useRef<HTMLDivElement>(null)

  const show = (next: LeadPlace) => {
    setPlace(next)
    body.current?.focus()
  }

  const work: LeadWork = { lead, issues, started, notes, now, show }

  const shown =
    place.page === "issues" ? grouped.find(({ issue }) => issue.number === place.issue) : undefined

  const content = () => {
    if (place.page === "home")
      return <Home {...work} openPullRequests={openPullRequests} working={working} />

    if (shown !== undefined) return <IssueContent {...work} grouped={shown} place={place} />

    const { Content } = leadPages[place.page]

    return <Content {...work} />
  }

  return (
    <Tabs value={place.page} className="@container min-h-0 flex-1 gap-0">
      <PageTabs
        place={place}
        counts={{
          issues: issues.filter(({ standing }) => !Predicate.isTagged(standing, "Done")).length,
          pullRequests: openPullRequests.length,
          threads: working.length,
          notes: notes.length,
        }}
        onOpen={setPlace}
      />
      <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <TabsContent
          key={shown?.issue.number ?? place.page}
          value={place.page}
          className="flex min-h-0 flex-col gap-4 overflow-y-auto p-3"
        >
          {content()}
        </TabsContent>
      </div>
    </Tabs>
  )
}
