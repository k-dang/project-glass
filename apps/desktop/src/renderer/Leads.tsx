import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type Issue,
  type IssueStanding,
  type Lead,
  LeadMark,
  type RequestPart,
  type Thread,
  type ThreadPullRequest,
} from "@glass/contracts"
import { Link, useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import type { Link as MarkdownLink, Nodes, Root } from "mdast"
import {
  Anchor,
  Archive,
  Bird,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Compass,
  Flame,
  Gem,
  Leaf,
  type LucideIcon,
  Mountain,
  Rocket,
} from "lucide-react"
import {
  createContext,
  type ReactNode,
  use,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { useMinuteClock } from "./Inbox"
import { threadsInInboxAtom } from "./inboxArea"
import { ago } from "./PullRequestRow"
import { settledProblem } from "./problems"
import { RequestCard } from "./RequestCard"
import { SidePanel } from "./SidePanel"
import {
  type Standing,
  StandingIcon,
  standingLooks,
  standingsAtom,
  noPullRequests,
  waitingRequests,
} from "./standing"
import { checksLabels, StatusIcon, warningTone } from "./status"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { useThreadPullRequest } from "./ThreadPullRequest"
import {
  changeLeadAtom,
  issuesAtom,
  leadPaneAtom,
  removeThread,
  threadPullRequestsAtom,
  threadsAtom,
} from "./threadsArea"

interface Look {
  readonly label: string
  readonly icon: LucideIcon
  readonly tone: string
}

export type LeadThread = Thread & { readonly lead: Lead }

export const isLead = (thread: Thread): thread is LeadThread => thread.lead !== null

const leadMarks: Record<LeadMark, Look> = {
  compass: { label: "Compass", icon: Compass, tone: "bg-violet-500" },
  anchor: { label: "Anchor", icon: Anchor, tone: "bg-teal-500" },
  flame: { label: "Flame", icon: Flame, tone: "bg-orange-500" },
  leaf: { label: "Leaf", icon: Leaf, tone: "bg-emerald-500" },
  mountain: { label: "Mountain", icon: Mountain, tone: "bg-sky-500" },
  rocket: { label: "Rocket", icon: Rocket, tone: "bg-rose-500" },
  gem: { label: "Gem", icon: Gem, tone: "bg-indigo-500" },
  bird: { label: "Bird", icon: Bird, tone: "bg-amber-500" },
}

export function Mark(props: { mark: LeadMark; className?: string | undefined }) {
  const { icon: Icon, tone } = leadMarks[props.mark]

  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-md text-white",
        tone,
        props.className,
      )}
    >
      <Icon className="size-3" />
    </span>
  )
}

export function MarkPicker(props: {
  mark: LeadMark
  label: string
  onChange: (mark: LeadMark) => void
  className?: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            className="shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <Mark mark={props.mark} className={props.className} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <fieldset aria-label="Marks" className="grid grid-cols-4 gap-1">
          {LeadMark.literals.map((mark) => (
            <button
              key={mark}
              type="button"
              aria-label={leadMarks[mark].label}
              aria-pressed={mark === props.mark}
              className="rounded-md p-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent"
              onClick={() => {
                setOpen(false)
                props.onChange(mark)
              }}
            >
              <Mark mark={mark} className="size-6" />
            </button>
          ))}
        </fieldset>
      </PopoverContent>
    </Popover>
  )
}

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
      <span className="shrink-0 font-medium">{thread.name}</span>
      <span className="truncate text-xs text-muted-foreground" title={lead.mandate}>
        {lead.mandate}
      </span>
    </h1>
  )
}

export function StartedByLead(props: { lead: LeadThread; issue: number | null }) {
  const { lead } = props
  const issue = useLeadIssues(lead.id).find(({ number }) => number === props.issue)

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: lead.id }}
      className="flex min-w-0 shrink items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Mark mark={lead.lead.mark} className="size-4" />
      <span className="truncate">
        {lead.name}
        {issue !== undefined && ` · Issue ${issue.number}: ${issue.title}`}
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

function ThreadLine(props: { thread: Thread; standing: Standing }) {
  const pullRequest = useThreadPullRequest(props.thread.id)

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: props.thread.id }}
      aria-label={`${props.thread.name}, ${standingLooks[props.standing].label}`}
      className={overviewRow}
    >
      <StandingIcon standing={props.standing} />
      <span className="min-w-0 flex-1 truncate">{props.thread.name}</span>
      {pullRequest !== undefined && (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          #{pullRequest.ref.number}
        </span>
      )}
    </Link>
  )
}

function Asking(props: { thread: Thread; requests: ReadonlyArray<RequestPart> }) {
  const atoms = useMemo(() => threadAtoms(props.thread.id), [props.thread.id])

  return (
    <ThreadAtomsContext value={atoms}>
      <article aria-label={`${props.thread.name} asks`} className="flex flex-col gap-2 px-2 py-1.5">
        <Link
          to="/threads/$threadId"
          params={{ threadId: props.thread.id }}
          className="truncate text-sm font-medium underline-offset-2 hover:underline"
        >
          {props.thread.name}
        </Link>
        {props.requests.map((part) => (
          <RequestCard key={part.requestId} part={part} />
        ))}
      </article>
    </ThreadAtomsContext>
  )
}

function PullRequestLine(props: { pullRequest: ThreadPullRequest }) {
  const { ref, title, state } = props.pullRequest

  return (
    <Link
      to="/reviews/$owner/$repo/$number"
      params={ref}
      aria-label={`#${ref.number} ${title}`}
      className={overviewRow}
    >
      {Predicate.isTagged(state, "Open") && (
        <StatusIcon status={checksLabels[state.checks]} className="size-3.5 shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">#{ref.number}</span>
    </Link>
  )
}

function Mandate(props: { thread: LeadThread }) {
  const { thread } = props
  const { lead } = thread
  const saved = useAtomValue(changeLeadAtom(thread.id))
  const change = useAtomSet(changeLeadAtom(thread.id), { mode: "promiseExit" })
  const [draft, setDraft] = useState<string | null>(null)
  const problem = settledProblem(saved)

  const save = async () => {
    if (draft === null || draft.trim() === "") return

    if (Exit.isSuccess(await change({ ...lead, mandate: draft.trim() }))) setDraft(null)
  }

  return (
    <section aria-label="Mandate" className="flex flex-col gap-2 px-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">Mandate</h3>
        {draft === null && (
          <Button size="sm" variant="ghost" onClick={() => setDraft(lead.mandate)}>
            Edit
          </Button>
        )}
      </div>
      {draft === null ? (
        <p className="text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {lead.mandate}
        </p>
      ) : (
        <>
          <Textarea
            aria-label="Mandate"
            className="min-h-24 text-sm"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={saved.waiting || draft.trim() === ""}
              onClick={() => void save()}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </>
      )}
      {problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problem.detail}
        </p>
      )}
    </section>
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
        description="Glass removes its transcript and its copy of the repository, with any work there that isn't pushed. The Threads it started stay as they are."
        confirmLabel="Retire Lead"
        onConfirm={retireNow}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}

const issueLooks: Record<IssueStanding["_tag"], Look> = {
  NeedsYou: { label: "Needs you", icon: CircleDot, tone: warningTone },
  InProgress: {
    label: "In progress",
    icon: CircleDashed,
    tone: "text-sky-600 dark:text-sky-400",
  },
  Done: { label: "Done", icon: CircleCheck, tone: "text-muted-foreground" },
}

const DONE_SHOWN_FOR = 7 * 24 * 60 * 60 * 1000

const noIssues: ReadonlyArray<Issue> = []

export const useLeadIssues = (leadId: string) => {
  const all = Option.getOrElse(AsyncResult.value(useAtomValue(issuesAtom)), () => noIssues)

  return useMemo(
    () =>
      all
        .filter((issue) => issue.leadId === leadId)
        .toSorted((a, b) => DateTime.Order(b.changedAt, a.changedAt)),
    [all, leadId],
  )
}

export const needsYou = (issues: ReadonlyArray<Issue>) =>
  issues.filter(({ standing }) => Predicate.isTagged(standing, "NeedsYou"))

export const IssueLinks = createContext<((number: number) => void) | null>(null)

const LEAD_LINK = /^glass:\/\/(issue|thread)\/([^/?#\s]+)$/

const LEAD_PATH = /^\/glass-lead\/(issue|thread)\/(.+)$/

const linksIn = (node: Nodes): ReadonlyArray<MarkdownLink> =>
  node.type === "link" ? [node] : "children" in node ? node.children.flatMap(linksIn) : []

export const remarkLeadLinks = () => (tree: Root) => {
  for (const link of linksIn(tree)) {
    const [, kind, ref] = LEAD_LINK.exec(link.url) ?? []

    if (kind !== undefined && ref !== undefined) link.url = `/glass-lead/${kind}/${ref}`
  }
}

export const leadLinkOf = (href: string | undefined) => {
  const [, kind, ref = ""] = (href === undefined ? null : LEAD_PATH.exec(href)) ?? []

  if (kind === "thread") return { kind, threadId: decodeURIComponent(ref) } as const

  return kind === "issue" && /^\d+$/.test(ref) ? ({ kind, number: Number(ref) } as const) : null
}

export function LeadLink(props: {
  link: NonNullable<ReturnType<typeof leadLinkOf>>
  className: string
  children: ReactNode
}) {
  const { link } = props
  const openIssue = use(IssueLinks)

  if (link.kind === "thread")
    return (
      <Link
        to="/threads/$threadId"
        params={{ threadId: link.threadId }}
        className={props.className}
      >
        {props.children}
      </Link>
    )

  if (openIssue === null) return props.children

  return (
    <button type="button" className={props.className} onClick={() => openIssue(link.number)}>
      {props.children}
    </button>
  )
}

function IssueRow(props: {
  issue: Issue
  threads: ReadonlyArray<Thread>
  now: Date
  described?: boolean
  shown?: boolean
}) {
  const { issue, shown = false } = props
  const look = issueLooks[issue.standing._tag]
  const standingOf = useAtomValue(standingsAtom)
  const row = useRef<HTMLElement>(null)

  useEffect(() => {
    if (shown) row.current?.scrollIntoView({ block: "nearest" })
  }, [shown])

  return (
    <article
      ref={row}
      aria-label={`Issue ${issue.number}: ${issue.title}`}
      aria-current={shown || undefined}
      className="flex flex-col gap-1.5 rounded-md px-2 py-1.5 text-sm aria-[current]:bg-accent"
    >
      <div className="grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2">
        <look.icon aria-hidden className={cn("mt-0.5 size-3.5", look.tone)} />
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
        <span className="col-start-2 text-xs text-muted-foreground">
          Issue {issue.number}
          <span className="sr-only">, {look.label}</span>
          {Predicate.isTagged(issue.standing, "NeedsYou") && (
            <span className={cn("font-medium", look.tone)}> · {issue.standing.what}</span>
          )}
        </span>
      </div>
      {props.described && (
        <p className="pl-6 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {issue.description}
        </p>
      )}
      {props.threads.length > 0 && (
        <ul aria-label={`Threads of Issue ${issue.number}`} className="flex flex-col pl-4">
          {props.threads.map((thread) => (
            <li key={thread.id}>
              <ThreadLine thread={thread} standing={standingOf(thread.id)} />
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}

interface LeadWork {
  readonly lead: LeadThread
  readonly issues: ReadonlyArray<Issue>
  readonly started: ReadonlyArray<Thread>
  readonly shownIssue: number | null
  readonly now: Date
}

const threadsOf = (started: ReadonlyArray<Thread>, issue: Issue) =>
  started.filter((thread) => thread.issue === issue.number)

function Overview(props: LeadWork) {
  const { lead, issues, started, now } = props
  const waiting = useAtomValue(threadsInInboxAtom)

  const pullRequests = Option.getOrElse(
    AsyncResult.value(useAtomValue(threadPullRequestsAtom)),
    () => noPullRequests,
  )

  const asking = started.flatMap((thread) => {
    const requests = waitingRequests(waiting.get(thread.id))

    return requests.length === 0 ? [] : [{ thread, requests }]
  })

  const open = started.flatMap(({ id }) => {
    const pullRequest = pullRequests.get(id)

    return pullRequest !== undefined && Predicate.isTagged(pullRequest.state, "Open")
      ? [pullRequest]
      : []
  })

  const asked = needsYou(issues)
  const going = issues.filter(({ standing }) => Predicate.isTagged(standing, "InProgress"))

  const done = issues.filter(
    ({ standing, changedAt }) =>
      Predicate.isTagged(standing, "Done") &&
      now.getTime() - DateTime.toEpochMillis(changedAt) < DONE_SHOWN_FOR,
  )

  const row = (issue: Issue, threads: ReadonlyArray<Thread>) => (
    <IssueRow key={issue.number} issue={issue} threads={threads} now={now} />
  )

  return (
    <>
      <Mandate thread={lead} />
      <Group label="Needs you" count={asked.length + asking.length}>
        {asked.map((issue) => row(issue, threadsOf(started, issue)))}
        {asking.map(({ thread, requests }) => (
          <Asking key={thread.id} thread={thread} requests={requests} />
        ))}
      </Group>
      <Group label="In progress" count={going.length}>
        {going.map((issue) => row(issue, threadsOf(started, issue)))}
      </Group>
      <Group label="Pull requests" count={open.length}>
        <ul className="flex flex-col">
          {open.map((pullRequest) => (
            <li key={pullRequest.threadId}>
              <PullRequestLine pullRequest={pullRequest} />
            </li>
          ))}
        </ul>
      </Group>
      <Group label="Done" count={done.length}>
        {done.map((issue) => row(issue, []))}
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
  const { lead, issues, started, now, shownIssue } = props

  if (issues.length === 0)
    return (
      <p className="px-2 text-sm text-muted-foreground">
        No Issues yet. {lead.name} files one for each piece of work it takes on.
      </p>
    )

  return (
    <ul className="flex flex-col divide-y">
      {issues.map((issue) => (
        <li key={issue.number} className="py-1">
          <IssueRow
            issue={issue}
            threads={threadsOf(started, issue)}
            now={now}
            described
            shown={issue.number === shownIssue}
          />
        </li>
      ))}
    </ul>
  )
}

const leadTabs: ReadonlyArray<{
  readonly id: string
  readonly label: string
  readonly Content: (props: LeadWork) => ReactNode
}> = [
  { id: "overview", label: "Overview", Content: Overview },
  { id: "issues", label: "Issues", Content: IssuesTab },
]

const leadPaneWidthAtom = Atom.make(352).pipe(Atom.keepAlive)

export function LeadPane(props: { lead: LeadThread; onClose: () => void }) {
  const { lead } = props
  const listed = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const [pane, setPane] = useAtom(leadPaneAtom(lead.id))
  const issues = useLeadIssues(lead.id)
  const now = useMinuteClock()

  const work: LeadWork = {
    lead,
    issues,
    started: listed.filter(({ startedBy }) => startedBy === lead.id),
    shownIssue: pane.shownIssue,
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
        onValueChange={(tab: string) => setPane({ tab, shownIssue: null })}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="shrink-0 border-b px-5 py-2">
          <TabsList aria-label={`${lead.name}'s work`}>
            {leadTabs.map(({ id, label }) => (
              <TabsTrigger key={id} value={id}>
                {label}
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
