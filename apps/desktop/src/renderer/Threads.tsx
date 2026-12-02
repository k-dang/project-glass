import {
  RegistryContext,
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "@effect/atom-react"
import {
  type FailedRemoval,
  type RemovalWarnings,
  type Thread,
  isGone,
  isOutOfReach,
  type TurnEnd,
  type PlaceTag,
  repositoryKey,
  type SandboxStatus,
} from "@glass/contracts"
import { Link, Outlet, useNavigate, useParams } from "@tanstack/react-router"
import { Data, DateTime, Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  ChevronRight,
  FolderGit2,
  GitBranch,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  SquarePen,
  Trash2,
  Undo2,
} from "lucide-react"
import { cn } from "cn"
import {
  createContext,
  type RefObject,
  use,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Kbd } from "@/components/ui/kbd"
import { TooltipHint } from "@/components/ui/tooltip"
import {
  bringBackThreadAtom,
  failedRemovalsAtom,
  foldedLeadsAtom,
  issuesAtom,
  leadIssuesAtom,
  threadPullRequestsAtom,
  threadsAtom,
  threadsPanelOpenAtom,
  groupThreads,
  placeNames,
  checkRemoval,
  removeThread,
  removeSettledThreads,
  settledThreadsAtom,
  settledOpenAtom,
  type StartingThread,
  startingThreadsAtom,
  unseenTurnsAtom,
  workingThreadsAtom,
} from "./threadsArea"
import { inboxStreamAtom } from "./inboxArea"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { ThreadPullRequestBadge, useThreadPullRequest } from "./ThreadPullRequest"
import { useMinuteClock } from "./Inbox"
import { ago } from "./PullRequestRow"
import { type StatusLabel, turnEndingLooks } from "./status"
import { harnessNames } from "./harnesses"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { ThreadName } from "./ThreadName"
import { fadeIn } from "./fadeIn"
import { useShift } from "./useShift"
import { type Problem, problemOf, streamProblem } from "./problems"
import { ProblemAlert } from "./ProblemAlert"
import { useActions } from "./actions"
import { ShellPanelSlot, useShellSlotHost } from "./shellSlots"
import { ThreadViews } from "./ThreadView"
import { isLead, type LeadThread, needsYou } from "./Leads"
import { Mark } from "./leadMark"
import { StandingIcon, standingLooks, standingsAtom } from "./standing"
import { NewLeadButton, NewLeadDialog, newLeadOpenAtom } from "./NewLead"
import { shortcutLabel } from "./shortcutLabel"

const groupNames: Record<PlaceTag, string> = { ...placeNames, sandbox: "Sandboxes" }

const noThreads: ReadonlySet<string> = new Set()

const noUnseenTurns: ReadonlyMap<string, TurnEnd> = new Map()

const noFailedRemovals: ReadonlyArray<FailedRemoval> = []

const { working: workingMarker, waiting: waitingMarker } = standingLooks

const expiryFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
})

const sandboxLine = ({ reach, expiresAt }: SandboxStatus) => {
  if (isGone(reach)) return `Sandbox ${reach}`

  const expiry =
    expiresAt === null ? null : `Expires ${expiryFormat.format(DateTime.toDateUtc(expiresAt))}`

  return reach === "unreachable"
    ? ["Can't reach its Sandbox", expiry].filter(Boolean).join(" · ")
    : expiry
}

const threadLink =
  "flex flex-col gap-0.5 rounded-lg px-2 py-2 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:focus-visible:ring-0"

const panelId = "threads-panel"

const panelToggleId = "threads-panel-toggle"

export function ThreadsLayout() {
  const [panelOpen, setPanelOpen] = useAtom(threadsPanelOpenAtom)
  const threadId = useParams({ from: "/threads/$threadId", shouldThrow: false })?.threadId ?? null

  const panelSlot = useShellSlotHost(ShellPanelSlot)

  const setNewLeadOpen = useAtomSet(newLeadOpenAtom)

  const togglePanel = () => {
    if (panelOpen && document.getElementById(panelId)?.contains(document.activeElement))
      Array.from(document.querySelectorAll<HTMLElement>(`#${panelToggleId}`))
        .find((toggle) => toggle.checkVisibility())
        ?.focus()

    setPanelOpen((open) => !open)
  }

  useActions([
    {
      id: "threads-panel",
      title: panelOpen ? "Hide the Threads list" : "Show the Threads list",
      group: "Thread",
      icon: panelOpen ? PanelLeftClose : PanelLeftOpen,
      shortcut: { key: "b", mod: true, allowInEditable: true },
      run: togglePanel,
    },
    {
      id: "new-lead",
      title: "New Lead",
      group: "Thread",
      icon: Plus,
      run: () => setNewLeadOpen(true),
    },
  ])

  const panel = (
    <aside
      id={panelId}
      aria-label="Threads panel"
      hidden={!panelOpen}
      className="flex w-64 shrink-0 flex-col gap-2 pr-2 pb-2"
    >
      <div className="title-strip flex shrink-0 items-center justify-between pl-[max(0.5rem,calc(env(titlebar-area-x,0px)-3rem))]">
        <h2 className="text-base font-semibold">Threads</h2>
        <NewThreadLink />
      </div>
      <div className="no-scrollbar min-h-0 flex-1 scroll-fade-y overflow-y-auto">
        <ThreadList />
      </div>
    </aside>
  )

  return (
    <main aria-label="Threads" className="flex min-h-0 flex-1">
      {createPortal(panel, panelSlot)}
      <div className="flex min-w-0 flex-1 flex-col">
        <ThreadViews threadId={threadId} />
        <Outlet />
      </div>
      <NewLeadDialog />
    </main>
  )
}

export function ThreadsPanelToggle() {
  const [panelOpen, setPanelOpen] = useAtom(threadsPanelOpenAtom)
  const panelLabel = panelOpen ? "Hide Threads panel" : "Show Threads panel"
  const PanelIcon = panelOpen ? PanelLeftClose : PanelLeftOpen

  return (
    <TooltipHint
      content={
        <span className="flex items-center gap-2">
          {panelLabel} <Kbd>{shortcutLabel("B")}</Kbd>
        </span>
      }
      side="bottom"
    >
      <Button
        id={panelToggleId}
        variant="ghost"
        size="icon-sm"
        aria-label={panelLabel}
        aria-expanded={panelOpen}
        aria-controls={panelId}
        onClick={() => setPanelOpen((open) => !open)}
      >
        <PanelIcon aria-hidden />
      </Button>
    </TooltipHint>
  )
}

function NewThreadLink() {
  return (
    <TooltipHint
      content={
        <span className="flex items-center gap-2">
          New Thread <Kbd>{shortcutLabel("N")}</Kbd>
        </span>
      }
      side="bottom"
    >
      <Link
        to="/threads/new"
        aria-label="New Thread"
        className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
      >
        <SquarePen aria-hidden />
      </Link>
    </TooltipHint>
  )
}

const rowSources: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>> = [
  settledThreadsAtom,
  failedRemovalsAtom,
  unseenTurnsAtom,
  issuesAtom,
  workingThreadsAtom,
  threadPullRequestsAtom,
  inboxStreamAtom,
]

const rowsLoadedAtom = Atom.make((get) =>
  rowSources.every((atom) => AsyncResult.isNotInitial(get(atom))),
)

const loadingThreads = (
  <output className="px-2 text-sm text-muted-foreground">Loading Threads…</output>
)

function ThreadList() {
  const threads = useAtomValue(threadsAtom)
  const retry = useAtomRefresh(threadsAtom)
  const rowsLoaded = useAtomValue(rowsLoadedAtom)
  const now = useMinuteClock()

  const settledIds = Option.getOrElse(
    AsyncResult.value(useAtomValue(settledThreadsAtom)),
    () => noThreads,
  )

  const failed = Option.getOrElse(
    AsyncResult.value(useAtomValue(failedRemovalsAtom)),
    () => noFailedRemovals,
  )

  return AsyncResult.builder(threads)
    .onInitial(() => loadingThreads)
    .onFailure((cause) => (
      <ProblemAlert problem={streamProblem(cause)} action={{ label: "Retry", run: retry }} />
    ))
    .onSuccess((list) =>
      rowsLoaded ? (
        <ThreadNav list={list} failed={failed} settledIds={settledIds} now={now} />
      ) : (
        loadingThreads
      ),
    )
    .render()
}

const ListMounted = createContext<RefObject<boolean>>({ current: false })

function useArrival<E extends HTMLElement>(animates: boolean) {
  const mounted = use(ListMounted)
  const ref = useRef<E>(null)

  useLayoutEffect(() => {
    if (animates && mounted.current && ref.current !== null)
      fadeIn(ref.current, { translate: "0 -0.375rem" }, 200)
  }, [animates, mounted])

  return ref
}

function ThreadNav(props: {
  list: ReadonlyArray<Thread>
  failed: ReadonlyArray<FailedRemoval>
  settledIds: ReadonlySet<string>
  now: Date
}) {
  const { settledIds, now } = props
  const shown = props.list.filter((thread) => !thread.forReview)
  const listedIds = new Set(props.list.map(({ id }) => id))

  const starting = useAtomValue(startingThreadsAtom).filter(
    ({ threadId }) => threadId === null || !listedIds.has(threadId),
  )

  const mounted = useRef(false)
  const nav = useRef<HTMLElement>(null)
  useShift(nav)

  useEffect(() => {
    mounted.current = true

    return () => {
      mounted.current = false
    }
  }, [])

  const leads = shown.filter(isLead)
  const leadsById = new Map(leads.map((lead) => [lead.id, lead]))

  const apart = shown.filter(
    ({ id, lead, startedBy }) =>
      lead === null && (startedBy === null || !leadsById.has(startedBy) || settledIds.has(id)),
  )

  const ordinary = apart.filter(({ id }) => !settledIds.has(id))
  const settled = apart.filter(({ id }) => settledIds.has(id))

  return (
    <ListMounted value={mounted}>
      <nav ref={nav} aria-label="Threads list" className="flex min-h-full flex-col gap-4">
        <FailedRemovals failed={props.failed} />
        <section aria-label="Leads" className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <GroupHeading name="Leads" />
            <NewLeadButton />
          </div>
          {leads.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {leads.map((lead) => (
                <LeadRow
                  key={lead.id}
                  lead={lead}
                  started={shown.filter(
                    ({ id, startedBy }) => startedBy === lead.id && !settledIds.has(id),
                  )}
                  now={now}
                />
              ))}
            </ul>
          )}
        </section>
        {shown.length === 0 && starting.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">No Threads yet.</p>
        )}
        {groupThreads(ordinary, starting).map(
          ({ machine, starting: startingHere, threads: onMachine }) => (
            <section key={machine} aria-label={groupNames[machine]} className="flex flex-col gap-1">
              <GroupHeading name={groupNames[machine]} />
              {startingHere.length > 0 && (
                <ul className="flex flex-col gap-0.5">
                  {startingHere.map((start) => (
                    <StartingRow key={start.startId} starting={start} />
                  ))}
                </ul>
              )}
              <ThreadRows threads={onMachine} leads={leadsById} now={now} settled={false} />
            </section>
          ),
        )}
        {settled.length > 0 && <SettledSection threads={settled} leads={leadsById} now={now} />}
      </nav>
    </ListMounted>
  )
}

function GroupHeading(props: { name: string }) {
  const ref = useArrival<HTMLHeadingElement>(true)

  return (
    <h2
      ref={ref}
      data-shift-key={`group:${props.name}`}
      className="px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
    >
      {props.name}
    </h2>
  )
}

function ThreadRows(props: {
  threads: ReadonlyArray<Thread>
  now: Date
  settled: boolean
  leads: ReadonlyMap<string, LeadThread>
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {props.threads.map((thread) => (
        <ThreadRow
          key={thread.id}
          thread={thread}
          now={props.now}
          settled={props.settled}
          startedBy={thread.startedBy === null ? undefined : props.leads.get(thread.startedBy)}
        />
      ))}
    </ul>
  )
}

function FailedRemovals(props: { failed: ReadonlyArray<FailedRemoval> }) {
  const registry = useContext(RegistryContext)

  if (props.failed.length === 0) return null

  return (
    <section aria-label="Couldn't remove" className="flex flex-col gap-1">
      <GroupHeading name="Couldn't remove" />
      <ul className="flex flex-col gap-0.5">
        {props.failed.map(({ thread, reason }) => (
          <li
            key={thread.id}
            data-shift-key={thread.id}
            className="flex items-start gap-1 rounded-lg px-2 py-2"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <ThreadName
                name={thread.name}
                className="truncate text-sm font-semibold text-muted-foreground"
              />
              <span className="text-xs text-destructive">{reason}</span>
            </span>
            <TooltipHint content="Remove again">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${thread.name} again`}
                onClick={() => void removeThread(registry, thread)}
              >
                <Trash2 aria-hidden />
              </Button>
            </TooltipHint>
          </li>
        ))}
      </ul>
    </section>
  )
}

function SettledSection(props: {
  threads: ReadonlyArray<Thread>
  leads: ReadonlyMap<string, LeadThread>
  now: Date
}) {
  const [open, setOpen] = useAtom(settledOpenAtom)
  const registry = useContext(RegistryContext)
  const navigate = useNavigate()
  const openId = useParams({ strict: false }).threadId
  const [removal, setRemoval] = useState<"idle" | "confirming" | "removing">("idle")
  const removing = removal === "removing"

  const removeAll = async () => {
    setRemoval("removing")

    await removeSettledThreads(registry, props.threads, ({ id }) => {
      if (id === openId) void navigate({ to: "/threads" })
    })

    setRemoval("idle")
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<section />}
      aria-label="Settled"
      className="mt-auto flex flex-col gap-1"
    >
      <div data-shift-key="settled" className="group/settled flex items-center pr-1">
        <h2 className="min-w-0 flex-1">
          <CollapsibleTrigger className="group/trigger flex w-full items-center gap-1 rounded-sm px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            Settled
            <span className="tabular-nums">{props.threads.length}</span>
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform duration-200 ease-out group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
            />
          </CollapsibleTrigger>
        </h2>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={removing ? "Removing Settled Threads" : "Remove Settled Threads"}
          disabled={removing}
          onClick={() => setRemoval("confirming")}
          className={cn(
            "group-hover/settled:opacity-100 focus-visible:opacity-100",
            removing ? "disabled:opacity-100" : "opacity-0",
          )}
        >
          {removing ? (
            <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Trash2 aria-hidden />
          )}
        </Button>
      </div>
      <CollapsibleContent>
        <ThreadRows threads={props.threads} leads={props.leads} now={props.now} settled />
      </CollapsibleContent>
      <ConfirmationDialog
        open={removal === "confirming"}
        title={
          props.threads.length === 1
            ? "Remove 1 Settled Thread?"
            : `Remove ${props.threads.length} Settled Threads?`
        }
        description="Glass removes each one without uncommitted changes, deleting its worktree or Sandbox and its transcript. Branches and their commits stay. Any with uncommitted changes stay listed for you to check."
        confirmLabel="Remove Threads"
        onConfirm={() => void removeAll()}
        onCancel={() => setRemoval("idle")}
      />
    </Collapsible>
  )
}

type RemovalWarning = Exclude<RemovalWarnings["uncommittedChanges"], "none">

const removalWarning = (thread: Thread, warning: RemovalWarning) => {
  const inSandbox = Predicate.isTagged(thread.place, "sandbox")

  if (warning === "unchecked")
    return inSandbox
      ? "Glass couldn't reach its Sandbox to check for uncommitted changes. Removing it deletes the Sandbox and everything in it."
      : `Glass couldn't check its worktree for uncommitted changes. Removing it discards any. The branch ${thread.name} and its commits stay.`

  return inSandbox
    ? "Its Sandbox has uncommitted changes, which removing it discards along with the Sandbox."
    : `Its worktree has uncommitted changes, which removing it discards. The branch ${thread.name} and its commits stay.`
}

const rowAction =
  "opacity-0 transition-none disabled:opacity-0 group-hover/row:opacity-100 group-hover/row:disabled:opacity-100 focus-visible:opacity-100"

function BringBackButton(props: { thread: Thread }) {
  const bringBack = useAtomSet(bringBackThreadAtom)

  return (
    <TooltipHint content="Bring back">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Bring back ${props.thread.name}`}
        onClick={() => bringBack(props.thread.id)}
        className={rowAction}
      >
        <Undo2 aria-hidden />
      </Button>
    </TooltipHint>
  )
}

type Removal = Data.TaggedEnum<{
  Idle: {}
  Checking: {}
  Confirming: { readonly warning: RemovalWarning }
  CheckFailed: { readonly problem: Problem }
}>

const Removal = Data.taggedEnum<Removal>()

const notRemoving = Removal.Idle()

function useRemoval(thread: Thread) {
  const navigate = useNavigate()
  const open = useParams({ strict: false }).threadId === thread.id
  const registry = useContext(RegistryContext)
  const [removal, setRemoval] = useState<Removal>(notRemoving)

  const removeNow = () => {
    setRemoval(notRemoving)

    if (open) void navigate({ to: "/threads" })

    void removeThread(registry, thread)
  }

  const start = async () => {
    setRemoval(Removal.Checking())

    const exit = await checkRemoval(registry, thread.id)

    if (Exit.isFailure(exit)) setRemoval(Removal.CheckFailed({ problem: problemOf(exit.cause) }))
    else if (exit.value.uncommittedChanges === "none") removeNow()
    else setRemoval(Removal.Confirming({ warning: exit.value.uncommittedChanges }))
  }

  const confirming = Removal.$is("Confirming")(removal) ? removal : null

  return {
    button: (
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Remove ${thread.name}`}
        disabled={Removal.$is("Checking")(removal)}
        onClick={() => void start()}
        className={rowAction}
      >
        <Trash2 aria-hidden />
      </Button>
    ),
    problem: Removal.$is("CheckFailed")(removal) && (
      <p role="alert" className="px-2 pt-0.5 text-xs text-destructive">
        {removal.problem.detail}
      </p>
    ),
    dialog: (
      <ConfirmationDialog
        open={confirming !== null}
        title={`Remove ${thread.name}?`}
        description={confirming === null ? "" : removalWarning(thread, confirming.warning)}
        confirmLabel="Remove Thread"
        onConfirm={removeNow}
        onCancel={() => setRemoval(notRemoving)}
      />
    ),
  }
}

const lineRow =
  "flex w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:focus-visible:ring-0"

function useThreadMarker(threadId: string) {
  const standing = useAtomValue(standingsAtom)(threadId)

  const unseen = Option.getOrElse(
    AsyncResult.value(useAtomValue(unseenTurnsAtom)),
    () => noUnseenTurns,
  ).get(threadId)

  const showsWorking = unseen === undefined && standing === "working"

  const marker =
    standing === "waiting"
      ? waitingMarker
      : unseen !== undefined
        ? turnEndingLooks[unseen.ending._tag]
        : showsWorking
          ? workingMarker
          : null

  return { marker, showsWorking }
}

function MarkerIcon(props: { marker: StatusLabel; spins: boolean }) {
  return (
    <props.marker.icon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0",
        props.spins && "animate-spin [animation-duration:2.5s] motion-reduce:animate-none",
      )}
    />
  )
}

function LeadRow(props: { lead: LeadThread; started: ReadonlyArray<Thread>; now: Date }) {
  const { lead, started } = props
  const arrival = useArrival<HTMLLIElement>(true)
  const [folded, setFolded] = useAtom(foldedLeadsAtom)
  const standingOf = useAtomValue(standingsAtom)
  const open = !folded.has(lead.id)
  const nestedId = useId()
  const markerId = useId()
  const needsYouId = useId()
  const { marker, showsWorking } = useThreadMarker(lead.id)

  const issues = useAtomValue(leadIssuesAtom(lead.id))

  const needing =
    needsYou(issues).length +
    [lead, ...started].filter(({ id }) => standingOf(id) === "waiting").length

  const fold = () =>
    setFolded((current) => {
      const next = new Set(current)

      if (!next.delete(lead.id)) next.add(lead.id)

      return next
    })

  return (
    <li ref={arrival} data-shift-key={lead.id}>
      <div className="relative">
        <Link
          to="/threads/$threadId"
          params={{ threadId: lead.id }}
          aria-label={lead.name}
          aria-describedby={
            [...(marker === null ? [] : [markerId]), ...(needing === 0 ? [] : [needsYouId])].join(
              " ",
            ) || undefined
          }
          className={cn(lineRow, "pl-6")}
        >
          <Mark mark={lead.lead.mark} />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{lead.name}</span>
          {marker !== null && (
            <span key={marker.label} className={cn("flex shrink-0 items-center", marker.tone)}>
              <MarkerIcon marker={marker} spins={showsWorking} />
              <span id={markerId} className="sr-only">
                {marker.label}
              </span>
            </span>
          )}
          {needing > 0 && (
            <Badge aria-hidden className="h-4 min-w-4 rounded-full px-1 text-[10px] tabular-nums">
              {needing}
            </Badge>
          )}
          <span id={needsYouId} className="sr-only">
            {needing} waiting on you
          </span>
        </Link>
        {started.length > 0 && (
          <button
            type="button"
            aria-label={open ? `Hide Threads of ${lead.name}` : `Show Threads of ${lead.name}`}
            aria-expanded={open}
            aria-controls={nestedId}
            className="absolute top-2 left-1 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={fold}
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "size-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
          </button>
        )}
      </div>
      {started.length > 0 && (
        <ul
          id={nestedId}
          hidden={!open}
          aria-label={`Threads of ${lead.name}`}
          className="ml-3 flex flex-col gap-0.5 border-l pl-1"
        >
          {started.map((thread) => (
            <StartedRow key={thread.id} thread={thread} now={props.now} />
          ))}
        </ul>
      )}
    </li>
  )
}

function StartedRow(props: { thread: Thread; now: Date }) {
  const { thread } = props
  const standing = useAtomValue(standingsAtom)(thread.id)
  const removal = useRemoval(thread)
  const standingId = useId()

  return (
    <li className="group/row relative">
      <Link
        to="/threads/$threadId"
        params={{ threadId: thread.id }}
        aria-label={thread.name}
        aria-describedby={standingId}
        className={cn(lineRow, "pr-7")}
      >
        <StandingIcon standing={standing} />
        <span id={standingId} className="sr-only">
          {standingLooks[standing].label}
        </span>
        <ThreadName name={thread.name} className="min-w-0 flex-1 truncate text-sm" />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums group-hover/row:opacity-0">
          {ago(DateTime.toDateUtc(thread.createdAt), props.now)}
        </span>
      </Link>
      <div className="absolute top-1 right-1">{removal.button}</div>
      {removal.problem}
      {removal.dialog}
    </li>
  )
}

function StartingRow(props: { starting: StartingThread }) {
  const { startId, input } = props.starting
  const arrival = useArrival<HTMLLIElement>(true)

  return (
    <li
      ref={arrival}
      data-shift-key={`starting:${startId}`}
      aria-busy
      className="flex flex-col gap-0.5 rounded-lg px-2 py-2"
    >
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{repositoryKey(input.repository)}</span>
        <span className={cn("flex shrink-0 items-center gap-1 font-medium", workingMarker.tone)}>
          <LoaderCircle
            aria-hidden
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          />
          Starting
        </span>
      </span>
      <span className="truncate text-sm font-semibold text-muted-foreground">{input.message}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <GitBranch aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">from {input.baseBranch}</span>
        <AgentHarnessIcon harness={input.harness} className="size-3 shrink-0" />
        <span className="sr-only">{harnessNames[input.harness]}</span>
      </span>
    </li>
  )
}

function ThreadRow(props: {
  thread: Thread
  now: Date
  settled: boolean
  startedBy: LeadThread | undefined
}) {
  const { thread, startedBy } = props

  const replacesStarting = useAtomValue(startingThreadsAtom).some(
    ({ threadId }) => threadId === thread.id,
  )

  const [arrives] = useState(!props.settled && !replacesStarting)
  const arrival = useArrival<HTMLLIElement>(arrives)
  const removal = useRemoval(thread)
  const repositoryId = useId()
  const leadId = useId()
  const markerId = useId()

  const { sandbox } = thread
  const sandboxText = sandbox === null ? null : sandboxLine(sandbox)
  const originId = useId()
  const harnessId = useId()
  const pullRequestId = useId()
  const pullRequest = useThreadPullRequest(thread.id)

  const { marker, showsWorking } = useThreadMarker(thread.id)

  return (
    <li ref={arrival} data-shift-key={thread.id} className="group/row relative">
      <Link
        to="/threads/$threadId"
        params={{ threadId: thread.id }}
        aria-label={thread.name}
        aria-describedby={[
          ...(startedBy === undefined ? [] : [leadId]),
          repositoryId,
          ...(marker === null ? [] : [markerId]),
          originId,
          ...(pullRequest === undefined ? [] : [pullRequestId]),
          harnessId,
        ].join(" ")}
        className={cn(threadLink, sandbox !== null && isOutOfReach(sandbox.reach) && "opacity-60")}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {startedBy === undefined ? (
            <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <>
              <Mark mark={startedBy.lead.mark} className="size-4" />
              <span id={leadId} className="shrink-0 font-medium">
                {startedBy.name}
              </span>
            </>
          )}
          <span id={repositoryId} className="min-w-0 flex-1 truncate">
            {repositoryKey(thread.repository)}
          </span>
          {marker === null ? (
            <span className="shrink-0 tabular-nums">
              {ago(DateTime.toDateUtc(thread.createdAt), props.now)}
            </span>
          ) : (
            <span
              key={marker.label}
              id={markerId}
              className={cn(
                "flex shrink-0 items-center gap-1 font-medium transition-[opacity,filter] duration-200 ease-out starting:opacity-0 starting:blur-[2px]",
                marker.tone,
              )}
            >
              <MarkerIcon marker={marker} spins={showsWorking} />
              {marker.label}
            </span>
          )}
        </span>
        <ThreadName
          name={thread.name}
          className={cn("truncate text-sm font-semibold", showsWorking && "text-muted-foreground")}
        />
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {sandboxText === null ? (
            <>
              <GitBranch aria-hidden className="size-3.5 shrink-0" />
              <span id={originId} className="min-w-0 flex-1 truncate">
                from {thread.baseBranch}
              </span>
            </>
          ) : (
            <span
              id={originId}
              className={cn(
                "min-w-0 flex-1 truncate",
                isGone(sandbox?.reach) && "text-destructive",
              )}
            >
              {sandboxText}
            </span>
          )}
          <span className="flex shrink-0 items-center gap-1.5 group-hover/row:opacity-0 group-has-[button:focus-visible]/row:opacity-0">
            {pullRequest !== undefined && (
              <ThreadPullRequestBadge id={pullRequestId} pullRequest={pullRequest} />
            )}
            <AgentHarnessIcon harness={thread.harness} className="size-3" />
            <span id={harnessId} className="sr-only">
              {harnessNames[thread.harness]}
            </span>
          </span>
        </span>
      </Link>
      <div className="absolute right-1 bottom-1 flex gap-0.5">
        {props.settled && <BringBackButton thread={thread} />}
        {removal.button}
      </div>
      {removal.problem}
      {removal.dialog}
    </li>
  )
}
