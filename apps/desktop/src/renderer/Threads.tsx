import {
  RegistryContext,
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "@effect/atom-react"
import {
  type FailedRemoval,
  harnessDefinitions,
  type KeptThread,
  type Thread,
  isGone,
  isOutOfReach,
  type PlaceTag,
  repositoryKey,
  type SandboxStatus,
} from "@glass/contracts"
import { Link, Outlet, useParams, useRouter } from "@tanstack/react-router"
import { DateTime, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  Check,
  ChevronRight,
  FolderGit2,
  GitBranch,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Square,
  SquarePen,
  Trash2,
  Undo2,
  type LucideIcon,
} from "lucide-react"
import { cn } from "cn"
import {
  createContext,
  memo,
  type RefObject,
  use,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from "react"
import { createPortal, flushSync } from "react-dom"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Kbd } from "@/components/ui/kbd"
import { TooltipHint } from "@/components/ui/tooltip"
import {
  bringBackThreadAtom,
  settleThreadAtom,
  failedRemovalsAtom,
  foldedLeadsAtom,
  issuesAtom,
  threadPullRequestsAtom,
  threadsAtom,
  threadsPanelOpenAtom,
  groupThreads,
  placeIcons,
  placeNames,
  removeThread,
  removeSettledThreads,
  settledOpenAtom,
  type StartingThread,
  startingThreadsAtom,
  threadStandingsAtom,
} from "./threadsArea"
import { watchedInboxAtom } from "./inboxArea"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { ThreadPullRequestBadge, useThreadPullRequest } from "./ThreadPullRequest"
import { Age } from "./age"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { ThreadName } from "./ThreadName"
import { fadeIn } from "./fadeIn"
import { useShift } from "./useShift"
import { streamProblem } from "./problems"
import { ProblemAlert } from "./ProblemAlert"
import { useActions } from "./actions"
import { ShellPanelSlot, useShellSlotHost } from "./shellSlots"
import { ThreadViews } from "./ThreadView"
import { isLead, type LeadThread } from "./Leads"
import { leadRequestsAtom } from "./leadRequests"
import { Mark } from "./leadMark"
import {
  activeLookOf,
  isBusy,
  isWaitingOnYou,
  markerOf,
  pullRequestLook,
  settledThreadsAtom,
  StandingIcon,
  standingsAtom,
  waitingLook,
  workingLook,
} from "./standing"
import { turnEndingLooks } from "./status"
import { NewLeadButton, NewLeadDialog, newLeadOpenAtom } from "./NewLead"
import { shortcutLabel } from "./shortcutLabel"

const groupNames: Record<PlaceTag, string> = { ...placeNames, sandbox: "Sandboxes" }

const noFailedRemovals: ReadonlyArray<FailedRemoval> = []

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
  "flex flex-col gap-0.5 rounded-lg px-2 py-2 outline-none group-hover/row:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:focus-visible:ring-0"

const panelId = "threads-panel"

const panelToggleId = "threads-panel-toggle"

function useThreadsPanel() {
  const [panelOpen, setPanelOpen] = useAtom(threadsPanelOpenAtom)

  const togglePanel = () => {
    const focused = document.activeElement

    const movesFocus =
      focused?.id === panelToggleId || document.getElementById(panelId)?.contains(focused)

    flushSync(() => setPanelOpen((open) => !open))

    if (movesFocus) document.getElementById(panelToggleId)?.focus()
  }

  return { panelOpen, togglePanel }
}

export function ThreadsLayout() {
  const { panelOpen, togglePanel } = useThreadsPanel()
  const threadId = useParams({ from: "/threads/$threadId", shouldThrow: false })?.threadId ?? null

  const panelSlot = useShellSlotHost(ShellPanelSlot)

  const setNewLeadOpen = useAtomSet(newLeadOpenAtom)

  useActions([
    {
      id: "threads-panel",
      title: panelOpen ? "Hide the Threads list" : "Show the Threads list",
      group: "Thread",
      icon: panelOpen ? PanelLeftClose : PanelLeftOpen,
      shortcut: { key: "b", mod: true, allowInEditable: true, beforeWidgets: true },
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
      <div className="title-strip flex shrink-0 items-center gap-1 pl-[max(0.5rem,calc(env(titlebar-area-x,0px)-3rem))]">
        {panelOpen && <ThreadsPanelToggle />}
        <h2 className="flex-1 text-base font-semibold">Threads</h2>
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
      <div className="relative flex min-w-0 flex-1 flex-col">
        <ThreadViews threadId={threadId} />
        <Outlet />
      </div>
      <NewLeadDialog />
    </main>
  )
}

export function ThreadsPanelToggle() {
  const { panelOpen, togglePanel } = useThreadsPanel()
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
        onClick={togglePanel}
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
  threadStandingsAtom,
  failedRemovalsAtom,
  issuesAtom,
  threadPullRequestsAtom,
  watchedInboxAtom,
]

const rowsLoadedAtom = Atom.make((get) =>
  rowSources.every((atom) => AsyncResult.isNotInitial(get(atom))),
)

const loadingThreads = (
  <output aria-busy className="px-2 text-sm text-muted-foreground">
    Loading Threads…
  </output>
)

function ThreadList() {
  const threads = useAtomValue(threadsAtom)
  const retry = useAtomRefresh(threadsAtom)
  const rowsLoaded = useAtomValue(rowsLoadedAtom)

  const settledIds = useAtomValue(settledThreadsAtom)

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
        <ThreadNav list={list} failed={failed} settledIds={settledIds} />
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

const sidebarGroups = (shown: ReadonlyArray<Thread>, settledIds: ReadonlySet<string>) => {
  const leads = shown.filter(isLead)
  const leadsById = new Map(leads.map((lead) => [lead.id, lead]))
  const startedByLead = new Map(leads.map(({ id }) => [id, new Array<Thread>()]))
  const ordinary: Array<Thread> = []
  const settled: Array<Thread> = []

  for (const thread of shown) {
    if (isLead(thread)) continue

    const started = thread.startedBy === null ? undefined : startedByLead.get(thread.startedBy)

    if (settledIds.has(thread.id)) settled.push(thread)
    else if (started !== undefined) started.push(thread)
    else ordinary.push(thread)
  }

  return { leads, leadsById, startedByLead, ordinary, settled }
}

function ThreadNav(props: {
  list: ReadonlyArray<Thread>
  failed: ReadonlyArray<FailedRemoval>
  settledIds: ReadonlySet<string>
}) {
  const { settledIds } = props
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

  const { leads, leadsById, startedByLead, ordinary, settled } = sidebarGroups(shown, settledIds)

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
                <LeadRow key={lead.id} lead={lead} started={startedByLead.get(lead.id) ?? []} />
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
              <ThreadRows threads={onMachine} leads={leadsById} settled={false} />
            </section>
          ),
        )}
        {settled.length > 0 && <SettledSection threads={settled} leads={leadsById} />}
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
  settled: boolean
  leads: ReadonlyMap<string, LeadThread>
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {props.threads.map((thread) => (
        <ThreadRow
          key={thread.id}
          thread={thread}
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
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${thread.name} again`}
              onClick={() => void removeThread(registry, thread)}
            >
              <Trash2 aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const settledPage = 25

function SettledRows(props: {
  threads: ReadonlyArray<Thread>
  leads: ReadonlyMap<string, LeadThread>
}) {
  const openId = useParams({ strict: false }).threadId
  const [shown, setShown] = useState(settledPage)
  const visible = props.threads.filter(({ id }, index) => index < shown || id === openId)

  const next = props.threads
    .slice(shown, shown + settledPage)
    .filter(({ id }) => id !== openId).length

  return (
    <>
      <ThreadRows threads={visible} leads={props.leads} settled />
      {next > 0 && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setShown((count) => count + settledPage)}
          className="justify-start px-2 text-xs text-muted-foreground"
        >
          Show {next} more
        </Button>
      )}
    </>
  )
}

function useLeaveIfRemoved() {
  const router = useRouter()

  return (removed: ReadonlyArray<string>) => {
    const isOpen = router.state.matches.some(
      (match) => match.routeId === "/threads/$threadId" && removed.includes(match.params.threadId),
    )

    if (isOpen) void router.navigate({ to: "/threads" })
  }
}

const keptBecause: Record<KeptThread["reason"], string> = {
  uncommittedChanges: "Uncommitted changes",
  unchecked: "Couldn't check",
}

function SettledSection(props: {
  threads: ReadonlyArray<Thread>
  leads: ReadonlyMap<string, LeadThread>
}) {
  const [open, setOpen] = useAtom(settledOpenAtom)
  const registry = useContext(RegistryContext)
  const leaveIfRemoved = useLeaveIfRemoved()
  const [removeAllState, setRemoveAllState] = useState<"idle" | "confirming" | "removing">("idle")
  const [kept, setKept] = useState<ReadonlyArray<KeptThread>>([])
  const removing = removeAllState === "removing"

  const remove = async (threads: ReadonlyArray<Thread>, force: boolean) => {
    setKept([])
    setRemoveAllState("removing")

    const result = await removeSettledThreads(registry, threads, force)

    leaveIfRemoved(result.removed)
    setKept(result.kept)
    setRemoveAllState("idle")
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
              className="size-3.5 transition-transform duration-200 ease-out group-data-open/trigger:rotate-90 motion-reduce:transition-none"
            />
          </CollapsibleTrigger>
        </h2>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={removing ? "Removing Settled Threads" : "Remove Settled Threads"}
          disabled={removing}
          onClick={() => setRemoveAllState("confirming")}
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
      <CollapsibleContent className="flex flex-col gap-1">
        <SettledRows threads={props.threads} leads={props.leads} />
      </CollapsibleContent>
      <ConfirmationDialog
        open={removeAllState === "confirming"}
        title={
          props.threads.length === 1
            ? "Remove 1 Settled Thread?"
            : `Remove ${props.threads.length} Settled Threads?`
        }
        description="Glass removes each one, deleting its worktree or Sandbox and its transcript. Branches and their commits stay. It asks again before removing any with uncommitted changes."
        confirmLabel="Remove Threads"
        onConfirm={() => void remove(props.threads, false)}
        onCancel={() => setRemoveAllState("idle")}
      />
      <ConfirmationDialog
        open={kept.length > 0}
        title={
          kept.length === 1
            ? "Remove 1 kept Thread anyway?"
            : `Remove ${kept.length} kept Threads anyway?`
        }
        description="Glass kept these because they have uncommitted changes, or it couldn't check. Removing them anyway deletes that work with their worktrees or Sandboxes."
        confirmLabel="Remove anyway"
        onConfirm={() =>
          void remove(
            kept.map(({ thread }) => thread),
            true,
          )
        }
        onCancel={() => setKept([])}
      >
        <ul className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto text-sm">
          {kept.map(({ thread, reason }) => (
            <li key={thread.id} className="flex min-w-0 justify-between gap-3">
              <span className="truncate font-medium">{thread.name}</span>
              <span className="shrink-0 text-muted-foreground">{keptBecause[reason]}</span>
            </li>
          ))}
        </ul>
      </ConfirmationDialog>
    </Collapsible>
  )
}

const hiddenUnderRowAction =
  "group-has-[[data-row-action]]/row:group-hover/row:opacity-0 group-has-[[data-row-action]:focus-visible]/row:opacity-0"

function RowAction(props: {
  text: string
  threadName: string
  icon: LucideIcon
  onClick: () => void
}) {
  return (
    <div className="absolute top-1 right-0.5 rounded-md bg-accent opacity-0 group-hover/row:opacity-100 has-focus-visible:opacity-100">
      <Button
        data-row-action
        variant="ghost"
        size="xs"
        aria-label={`${props.text} ${props.threadName}`}
        onClick={props.onClick}
      >
        <props.icon data-icon="inline-start" aria-hidden />
        {props.text}
      </Button>
    </div>
  )
}

function SettleButton(props: { thread: Thread }) {
  const settle = useAtomSet(settleThreadAtom)

  const going = useAtomValue(standingsAtom, (standingOf) => {
    const standing = standingOf(props.thread.id)

    return isBusy(standing) || isWaitingOnYou(standing)
  })

  return (
    <RowAction
      text="Settle"
      threadName={props.thread.name}
      icon={going ? Square : Check}
      onClick={() => settle(props.thread.id)}
    />
  )
}

function BringBackButton(props: { thread: Thread }) {
  const bringBack = useAtomSet(bringBackThreadAtom)

  return (
    <RowAction
      text="Bring back"
      threadName={props.thread.name}
      icon={Undo2}
      onClick={() => bringBack(props.thread.id)}
    />
  )
}

function LeadRow(props: { lead: LeadThread; started: ReadonlyArray<Thread> }) {
  const { lead, started } = props
  const arrival = useArrival<HTMLLIElement>(true)
  const [folded, setFolded] = useAtom(foldedLeadsAtom)
  const standingOf = useAtomValue(standingsAtom)
  const open = !folded.has(lead.id)
  const summaryId = useId()
  const marker = markerOf(standingOf(lead.id))

  const { asks } = useAtomValue(leadRequestsAtom(lead.id))
  const needing = asks.length + Number(isWaitingOnYou(standingOf(lead.id)))
  const working = started.filter(({ id }) => isBusy(standingOf(id))).length

  const counts = [needing > 0 && `${needing} waiting on you`, working > 0 && `${working} working`]
    .filter(Boolean)
    .join(" · ")

  const ownMarker =
    marker === waitingLook || (needing > 0 && marker === turnEndingLooks.Done) ? null : marker

  const look = ownMarker ?? (needing > 0 ? waitingLook : working > 0 ? workingLook : null)

  const fold = () =>
    setFolded((current) => {
      const next = new Set(current)

      if (!next.delete(lead.id)) next.add(lead.id)

      return next
    })

  return (
    <Collapsible
      open={open}
      onOpenChange={fold}
      render={<li ref={arrival} />}
      data-shift-key={lead.id}
    >
      <div className="relative flex items-center gap-2.5 rounded-lg p-2 hover:bg-accent has-[[aria-current=page]]:bg-accent">
        <Link
          to="/threads/$threadId"
          params={{ threadId: lead.id }}
          aria-label={lead.name}
          aria-describedby={summaryId}
          className="absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:focus-visible:ring-0"
        />
        <Mark mark={lead.lead.mark} className="size-8 rounded-lg [&>svg]:size-4" />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-0.5">
            <span className="truncate text-sm font-semibold">{lead.name}</span>
            {started.length > 0 && (
              <CollapsibleTrigger
                aria-label={open ? `Hide Threads of ${lead.name}` : `Show Threads of ${lead.name}`}
                className="relative shrink-0 rounded-sm p-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronRight
                  aria-hidden
                  className={cn(
                    "size-3.5 transition-transform duration-200 ease-out motion-reduce:transition-none",
                    open && "rotate-90",
                  )}
                />
              </CollapsibleTrigger>
            )}
          </div>
          <span id={summaryId} className="truncate text-xs text-muted-foreground tabular-nums">
            {counts !== "" && ownMarker !== null && (
              <span className="sr-only">{ownMarker.label} </span>
            )}
            {counts || (ownMarker?.label ?? "All quiet")}
          </span>
        </div>
        {look !== null && <StandingIcon look={look} />}
      </div>
      {started.length > 0 && (
        <CollapsibleContent
          keepMounted
          render={<ul />}
          aria-label={`Threads of ${lead.name}`}
          className="flex flex-col gap-0.5 pt-0.5"
        >
          {started.map((thread) => (
            <StartedRow key={thread.id} thread={thread} />
          ))}
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

function StartedRow(props: { thread: Thread }) {
  const { thread } = props
  const pullRequest = useThreadPullRequest(thread.id)
  const active = useAtomValue(standingsAtom, (standingOf) => activeLookOf(standingOf(thread.id)))
  const look = active ?? pullRequestLook(pullRequest?.state)
  const standingId = useId()
  const detailsId = useId()
  const PlaceIcon = placeIcons[thread.place._tag]

  return (
    <li className="group/row relative">
      <Link
        to="/threads/$threadId"
        params={{ threadId: thread.id }}
        aria-label={thread.name}
        aria-describedby={`${standingId} ${detailsId}`}
        className={cn(threadLink, "min-w-0 py-1.5 pl-12.5 text-xs text-muted-foreground")}
      >
        <span className="flex min-w-0 items-center gap-2">
          <ThreadName
            name={thread.name}
            className={cn(
              "min-w-0 flex-1 overflow-hidden mask-r-from-90% text-sm whitespace-nowrap group-hover/row:text-foreground group-has-[[aria-current=page]]/row:text-foreground",
              active !== null && active !== workingLook && "font-medium text-foreground",
            )}
          />
          <span className={cn("flex shrink-0", hiddenUnderRowAction)}>
            {active === null && <Age at={thread.createdAt} className="tabular-nums" />}
            <span
              id={standingId}
              className={cn(
                active === null ? "sr-only" : "flex items-center gap-1 font-medium",
                look.tone,
              )}
            >
              {active !== null && <StandingIcon look={active} />}
              {look === waitingLook ? (
                <span>
                  Waiting<span className="sr-only"> on you</span>
                </span>
              ) : (
                look.label
              )}
            </span>
          </span>
        </span>
        <span id={detailsId} className="flex min-w-0 items-center gap-1.5">
          <PlaceIcon aria-hidden className="mr-auto size-3.5 shrink-0" />
          <span className="sr-only">{placeNames[thread.place._tag]}</span>
          {pullRequest !== undefined && <ThreadPullRequestBadge pullRequest={pullRequest} />}
          <AgentHarnessIcon harness={thread.harness} className="size-3 shrink-0" />
          <span className="sr-only">{harnessDefinitions[thread.harness].name}</span>
        </span>
      </Link>
      <SettleButton thread={thread} />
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
        <span className={cn("flex shrink-0 items-center gap-1 font-medium", workingLook.tone)}>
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
        <span className="sr-only">{harnessDefinitions[input.harness].name}</span>
      </span>
    </li>
  )
}

const ThreadRow = memo(function ThreadRow(props: {
  thread: Thread
  settled: boolean
  startedBy: LeadThread | undefined
}) {
  const { thread, startedBy } = props

  const replacesStarting = useAtomValue(startingThreadsAtom, (starting) =>
    starting.some(({ threadId }) => threadId === thread.id),
  )

  const [arrives] = useState(!props.settled && !replacesStarting)
  const arrival = useArrival<HTMLLIElement>(arrives)
  const repositoryId = useId()
  const leadId = useId()
  const markerId = useId()

  const { sandbox } = thread
  const sandboxText = sandbox === null ? null : sandboxLine(sandbox)
  const originId = useId()
  const harnessId = useId()
  const pullRequestId = useId()
  const pullRequest = useThreadPullRequest(thread.id)

  const marker = useAtomValue(standingsAtom, (standingOf) => markerOf(standingOf(thread.id)))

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
          <span className={cn("flex shrink-0", hiddenUnderRowAction)}>
            {marker === null ? (
              <Age at={thread.createdAt} className="tabular-nums" />
            ) : (
              <span
                key={marker.label}
                id={markerId}
                className={cn(
                  "flex items-center gap-1 font-medium transition-[opacity,filter] duration-200 ease-out starting:opacity-0 starting:blur-[2px]",
                  marker.tone,
                )}
              >
                <StandingIcon look={marker} />
                {marker.label}
              </span>
            )}
          </span>
        </span>
        <ThreadName
          name={thread.name}
          className={cn(
            "truncate text-sm font-semibold",
            marker === workingLook && "text-muted-foreground",
          )}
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
          <span className="flex shrink-0 items-center gap-1.5">
            {pullRequest !== undefined && (
              <ThreadPullRequestBadge id={pullRequestId} pullRequest={pullRequest} />
            )}
            <AgentHarnessIcon harness={thread.harness} className="size-3" />
            <span id={harnessId} className="sr-only">
              {harnessDefinitions[thread.harness].name}
            </span>
          </span>
        </span>
      </Link>
      {props.settled ? <BringBackButton thread={thread} /> : <SettleButton thread={thread} />}
    </li>
  )
})
