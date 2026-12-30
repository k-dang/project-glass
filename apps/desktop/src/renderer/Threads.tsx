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
  type Thread,
  isGone,
  isOutOfReach,
  type PlaceTag,
  type SandboxStatus,
  isLocalFolder,
  workplaceOf,
  isListed,
} from "@glass/contracts"
import { Link, Outlet, useParams } from "@tanstack/react-router"
import { DateTime, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  ChevronRight,
  Folder,
  FolderGit2,
  GitBranch,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  SquarePen,
  Trash2,
} from "lucide-react"
import { cn } from "cn"
import {
  createContext,
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  use,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  useState,
} from "react"
import { createPortal, flushSync } from "react-dom"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { TooltipHint } from "@/components/ui/tooltip"
import { shortcutLabel } from "./shortcutLabel"
import {
  failedRemovalsAtom,
  foldedLeadsAtom,
  threadPullRequestsAtom,
  threadsAtom,
  threadsPanelDockedAtom,
  threadsPanelOpenAtom,
  threadsPanelOverlayAtom,
  groupThreads,
  placeNames,
  removeThread,
  repositoryName,
  settledOpenAtom,
  type SidebarRow,
  type StartingThread,
  startingThreadsAtom,
  threadsListFoldsAtom,
  threadStandingsAtom,
  workingOpenAtom,
} from "./threadsArea"
import { watchedNeedsYouAtom } from "./needsYou"
import { readableText } from "./Mentions"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { ThreadPullRequestBadge, useThreadPullRequests } from "./ThreadPullRequest"
import { Age } from "./age"
import { LeadSettlingDialog } from "./LeadSettling"
import { SettledRemovalDialog, settledRemovalAtom } from "./SettledRemoval"
import { ThreadName } from "./ThreadName"
import { EditableThreadName, ThreadMenu, ThreadMenuTrigger, useIsRenaming } from "./ThreadMenu"
import { fadeIn } from "./fadeIn"
import {
  useSidebarGroups,
  rowAttributes,
  useRevealOpenThread,
  isThreadRow,
  useThreadWindow,
  leadKind,
  sidebarKind,
  groupMembers,
  startedKind,
  type ThreadPosition,
  type ThreadSection,
} from "./threadSidebar"
import { ThreadGroupRow, useOpenGroups } from "./ThreadGroupRow"
import {
  CompactThreadRow,
  hiddenUnderRowAction,
  RowLink,
  SettleButton,
  BringBackButton,
} from "./threadRowParts"
import { useShift } from "./useShift"
import { streamProblem } from "./problems"
import { ProblemAlert } from "./ProblemAlert"
import { useActions } from "./actions"
import { useShortcuts } from "./useShortcuts"
import { ShellPanelSlot, ShellTitleSlot, useShellSlotHost } from "./shellSlots"
import { ThreadViews } from "./ThreadView"
import type { ThreadWithLead } from "./Leads"
import { readyLook, readyPullRequestCountAtom } from "./leadPullRequests"
import { leadRequestsAtom } from "./leadRequests"
import { Mark } from "./leadMark"
import {
  isBusy,
  markerOf,
  stalledLook,
  StandingIcon,
  standingsAtom,
  threadsWithStandingAtom,
  waitingLook,
  workingLook,
} from "./standing"
import { type StatusLabel, turnEndingLooks } from "./status"
import { ThreadGroupDialog } from "./ThreadGroupDialog"
import { NewLeadButton, NewLeadDialog, newLeadOpenAtom } from "./NewLead"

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

const panelId = "threads-panel"

const panelToggleId = "threads-panel-toggle"

function useThreadsPanel() {
  const panelOpen = useAtomValue(threadsPanelOpenAtom)
  const setDocked = useAtomSet(threadsPanelDockedAtom)
  const [overlay, setOverlay] = useAtom(threadsPanelOverlayAtom)
  const returnFocus = useRef<HTMLElement | null>(null)

  const togglePanel = () => {
    const focused = document.activeElement

    if (overlay === false) returnFocus.current = focused instanceof HTMLElement ? focused : null

    const movesFocus =
      focused?.id === panelToggleId || document.getElementById(panelId)?.contains(focused)

    const setOpen = overlay === null ? setDocked : setOverlay
    flushSync(() => setOpen(!panelOpen))

    if (overlay && returnFocus.current?.isConnected) returnFocus.current.focus()
    else if (movesFocus || overlay === false) document.getElementById(panelToggleId)?.focus()
  }

  return { panelOpen, togglePanel, overlay, closeOverlay: () => setOverlay(false) }
}

export function ThreadsLayout() {
  const { panelOpen, togglePanel, overlay, closeOverlay } = useThreadsPanel()
  const threadId = useParams({ from: "/threads/$threadId", shouldThrow: false })?.threadId ?? null

  const panelSlot = useShellSlotHost(ShellPanelSlot)
  const titleSlot = useShellSlotHost(ShellTitleSlot)

  const setNewLeadOpen = useAtomSet(newLeadOpenAtom)

  useShortcuts(overlay ? [{ key: "Escape", run: togglePanel }] : [])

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
      className={cn(
        "flex w-64 shrink-0 flex-col gap-2 pr-2 pb-2",
        overlay && "absolute inset-y-0 left-14 z-20 bg-chrome shadow-lg",
      )}
    >
      <div className="title-strip flex shrink-0 items-center gap-1 pl-[max(0.5rem,calc(env(titlebar-area-x,0px)-3rem))]">
        {panelOpen && <ThreadsPanelToggle open onClick={togglePanel} />}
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
      {createPortal(
        <div className="flex shrink-0 items-center pl-2 empty:hidden">
          {!panelOpen && <ThreadsPanelToggle open={false} onClick={togglePanel} />}
        </div>,
        titleSlot,
      )}
      <div
        className="relative flex min-w-0 flex-1 flex-col"
        onPointerDownCapture={overlay ? closeOverlay : undefined}
        onFocusCapture={overlay ? closeOverlay : undefined}
      >
        <ThreadViews threadId={threadId} />
        <Outlet />
      </div>
      <NewLeadDialog />
      <LeadSettlingDialog />
      <SettledRemovalDialog />
      <ThreadGroupDialog />
    </main>
  )
}

function ThreadsPanelToggle({ open: panelOpen, onClick }: { open: boolean; onClick: () => void }) {
  const panelLabel = panelOpen ? "Hide Threads panel" : "Show Threads panel"
  const PanelIcon = panelOpen ? PanelLeftClose : PanelLeftOpen

  return (
    <TooltipHint content={panelLabel} shortcut={shortcutLabel("B")} side="bottom">
      <Button
        id={panelToggleId}
        variant="ghost"
        size="icon-sm"
        aria-label={panelLabel}
        aria-keyshortcuts="Meta+B Control+B"
        aria-expanded={panelOpen}
        aria-controls={panelId}
        onClick={onClick}
      >
        <PanelIcon aria-hidden />
      </Button>
    </TooltipHint>
  )
}

function NewThreadLink() {
  return (
    <TooltipHint content="New Thread" shortcut={shortcutLabel("N")} side="bottom">
      <Link
        to="/threads/new"
        aria-label="New Thread"
        aria-keyshortcuts="Meta+N Control+N"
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
  threadPullRequestsAtom,
  watchedNeedsYouAtom,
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
  const refreshThreads = useAtomRefresh(threadsAtom)
  const refreshStandings = useAtomRefresh(threadStandingsAtom)

  const standingsFailure = useAtomValue(threadStandingsAtom, (standings) =>
    AsyncResult.isFailure(standings) ? standings.cause : null,
  )

  const rowsLoaded = useAtomValue(rowsLoadedAtom)

  const failed = Option.getOrElse(
    AsyncResult.value(useAtomValue(failedRemovalsAtom)),
    () => noFailedRemovals,
  )

  const failure = (cause: Parameters<typeof streamProblem>[0]) => (
    <ProblemAlert
      problem={streamProblem(cause)}
      action={{
        label: "Retry",
        run: () => {
          refreshThreads()
          refreshStandings()
        },
      }}
    />
  )

  if (standingsFailure !== null) return failure(standingsFailure)

  return AsyncResult.builder(threads)
    .onInitial(() => loadingThreads)
    .onFailure(failure)
    .onSuccess((list) =>
      rowsLoaded ? (
        <ThreadMenu>
          <ThreadNav list={list} failed={failed} />
        </ThreadMenu>
      ) : (
        loadingThreads
      ),
    )
    .render()
}

const PreviousThreads = createContext<RefObject<ReadonlySet<string> | null>>({ current: null })

function Arrivals(props: { threads: ReadonlyArray<Thread>; children: ReactNode }) {
  const previous = useRef<ReadonlySet<string> | null>(null)

  useEffect(() => {
    previous.current = new Set(props.threads.map(({ id }) => id))
  }, [props.threads])

  return <PreviousThreads value={previous}>{props.children}</PreviousThreads>
}

function useArrival<E extends HTMLElement>(animates: boolean, id?: string) {
  const previous = use(PreviousThreads)
  const ref = useRef<E>(null)

  useLayoutEffect(() => {
    if (animates && previous.current && (!id || !previous.current.has(id)) && ref.current !== null)
      fadeIn(ref.current, { translate: "0 -0.375rem" }, 200)
  }, [animates, previous, id])

  return ref
}

function ThreadNav(props: { list: ReadonlyArray<Thread>; failed: ReadonlyArray<FailedRemoval> }) {
  const standingIds = useAtomValue(threadsWithStandingAtom)

  const shown = useMemo(
    () => props.list.filter((thread) => isListed(thread) && standingIds.has(thread.id)),
    [props.list, standingIds],
  )

  const starting = useAtomValue(startingThreadsAtom).filter(
    ({ threadId }) => !shown.some(({ id }) => id === threadId),
  )

  const nav = useRef<HTMLElement>(null)
  useShift(nav, useAtomValue(threadsListFoldsAtom))
  useRevealOpenThread(nav)

  const { leads, settledLeads, leadsById, startedByLead, groups, ordinary, working, settled } =
    useSidebarGroups(shown)

  return (
    <Arrivals threads={[...leads, ...ordinary]}>
      <nav
        ref={nav}
        tabIndex={-1}
        aria-label="Threads list"
        className="flex min-h-full flex-col gap-4 outline-none"
      >
        <FailedRemovals failed={props.failed} />
        <section aria-label="Leads" className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <GroupHeading name="Leads" />
            <NewLeadButton />
          </div>
          {leads.length > 0 && <LeadRows leads={leads} startedByLead={startedByLead} />}
        </section>
        {shown.length === 0 && starting.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">No Threads yet.</p>
        )}
        {groupThreads(ordinary, groups).map(({ machine, rows }) => (
          <section key={machine} aria-label={groupNames[machine]} className="flex flex-col gap-1">
            <GroupHeading name={groupNames[machine]} />
            <ThreadRows section={machine} rows={rows} leads={leadsById} />
          </section>
        ))}
        <div className="mt-auto flex flex-col gap-1 empty:hidden">
          {starting.length + working.length > 0 && (
            <FoldedSection
              name="Working"
              count={starting.length + working.length}
              threads={working}
              openAtom={workingOpenAtom}
            >
              {starting.length > 0 && (
                <ul className="flex flex-col gap-0.5">
                  {starting.map((start) => (
                    <StartingRow key={start.startId} starting={start} />
                  ))}
                </ul>
              )}
              <ThreadRows section="working" rows={working} leads={leadsById} />
            </FoldedSection>
          )}
          {settledLeads.length + settled.length > 0 && (
            <SettledSection settledLeads={settledLeads} rows={settled} leads={leadsById} />
          )}
        </div>
      </nav>
    </Arrivals>
  )
}

function GroupHeading(props: { name: string }) {
  const ref = useArrival<HTMLHeadingElement>(true)

  return (
    <h2
      ref={ref}
      data-shift-key={`group:${props.name}`}
      className="px-2 text-xs font-medium text-muted-foreground"
    >
      {props.name}
    </h2>
  )
}

type SettledSelection = {
  ids: ReadonlySet<string>
  targetsOf: (thread: Thread) => ReadonlyArray<Thread>
  select: (id: string, range: boolean) => void
  clear: () => void
}

function ThreadRows(props: {
  section: ThreadSection
  rows: ReadonlyArray<SidebarRow>
  selection?: SettledSelection
  leads: ReadonlyMap<string, ThreadWithLead>
}) {
  const { section } = props
  const openGroups = useOpenGroups(section === "settled", props.rows)
  const { list, rows } = useThreadWindow(props.rows, sidebarKind, openGroups, groupMembers)

  return (
    <ul ref={list} className="flex flex-col gap-0.5">
      {rows.map(({ thread: row, ...position }) =>
        isThreadRow(row) ? (
          <ThreadRow
            {...position}
            key={row.id}
            section={section}
            thread={row}
            selection={props.selection}
            startedBy={row.startedBy === null ? undefined : props.leads.get(row.startedBy)}
          />
        ) : (
          <ThreadGroupRow
            {...position}
            key={row.id}
            section={section}
            group={row}
            open={openGroups.has(row.id)}
          />
        ),
      )}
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

const threadsIn = (rows: ReadonlyArray<SidebarRow>) =>
  rows.flatMap((row) => (isThreadRow(row) ? [row] : row.members))

function SettledRows(props: {
  rows: ReadonlyArray<SidebarRow>
  leads: ReadonlyMap<string, ThreadWithLead>
}) {
  const openId = useParams({ strict: false }).threadId
  const [shown, setShown] = useState(settledPage)

  const holdsOpen = (row: SidebarRow) => threadsIn([row]).some(({ id }) => id === openId)

  const visible = props.rows.filter((row, index) => index < shown || holdsOpen(row))
  const selectable = visible.filter(isThreadRow)

  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set())
  const anchor = useRef<string | null>(null)
  const selected = selectable.filter(({ id }) => ids.has(id))

  if (selected.length !== ids.size) setIds(new Set(selected.map(({ id }) => id)))

  const clear = () => {
    anchor.current = null

    if (ids.size > 0) setIds(new Set())
  }

  const select = (id: string, range: boolean) => {
    const from = selectable.findIndex((thread) => thread.id === anchor.current)

    if (range && from !== -1) {
      const to = selectable.findIndex((thread) => thread.id === id)
      const rows = selectable.slice(Math.min(from, to), Math.max(from, to) + 1)

      setIds(new Set(rows.map((thread) => thread.id)))

      return
    }

    anchor.current = id
    const updated = new Set(ids)

    if (!updated.delete(id)) updated.add(id)
    setIds(updated)
  }

  const next = props.rows.slice(shown, shown + settledPage).filter((row) => !holdsOpen(row)).length

  return (
    <>
      <ThreadRows
        section="settled"
        rows={visible}
        leads={props.leads}
        selection={{
          ids,
          targetsOf: (thread) => (ids.has(thread.id) ? selected : [thread]),
          select,
          clear,
        }}
      />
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

function FoldedSection(props: {
  name: string
  count: number | null
  threads: ReadonlyArray<Thread>
  openAtom: Atom.Writable<boolean>
  action?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useAtom(props.openAtom)
  const arrival = useArrival<HTMLElement>(true)

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<section ref={arrival} />}
      aria-label={props.name}
      className="flex flex-col gap-1"
    >
      <div data-shift-key={`section:${props.name}`} className="group/section relative">
        <h2>
          <CollapsibleTrigger className="group/trigger flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {props.name}
            <span
              className={cn(
                "ml-auto tabular-nums",
                props.action && "group-hover/section:opacity-0 section-action-active:opacity-0",
              )}
            >
              {props.count}
            </span>
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform duration-200 ease-out group-data-open/trigger:rotate-90 motion-reduce:transition-none"
            />
          </CollapsibleTrigger>
        </h2>
        {props.action}
      </div>
      <CollapsibleContent className="flex flex-col gap-1">
        <Arrivals threads={props.threads}>{props.children}</Arrivals>
      </CollapsibleContent>
    </Collapsible>
  )
}

function SettledSection(props: {
  settledLeads: ReadonlyArray<ThreadWithLead>
  rows: ReadonlyArray<SidebarRow>
  leads: ReadonlyMap<string, ThreadWithLead>
}) {
  const [removal, setRemoval] = useAtom(settledRemovalAtom)
  const removing = removal === "removing"
  const { settledLeads } = props
  const threads = useMemo(() => threadsIn(props.rows), [props.rows])
  const listed = useMemo(() => [...settledLeads, ...threads], [settledLeads, threads])

  return (
    <FoldedSection
      name="Settled"
      count={threads.length === 0 ? null : threads.length}
      threads={listed}
      openAtom={settledOpenAtom}
      action={
        threads.length > 0 && (
          <Button
            data-section-action
            variant="ghost"
            size="icon-xs"
            aria-label={removing ? "Removing Settled Threads" : "Remove Settled Threads"}
            disabled={removing}
            onClick={() => setRemoval({ threads })}
            className={cn(
              "absolute inset-y-0 right-5.5 my-auto group-hover/section:opacity-100 focus-visible:opacity-100",
              removing ? "disabled:opacity-100" : "opacity-0",
            )}
          >
            {removing ? (
              <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />
            ) : (
              <Trash2 aria-hidden />
            )}
          </Button>
        )
      }
    >
      {settledLeads.length > 0 && (
        <ul aria-label="Settled Leads" className="flex flex-col gap-0.5">
          {settledLeads.map((lead) => (
            <SettledLeadRow key={lead.id} lead={lead} />
          ))}
        </ul>
      )}
      {threads.length > 0 && <SettledRows rows={props.rows} leads={props.leads} />}
    </FoldedSection>
  )
}

function SettledLeadRow(props: { lead: ThreadWithLead }) {
  const { lead } = props
  const arrival = useArrival<HTMLLIElement>(true, lead.id)
  const renaming = useIsRenaming(lead.id)
  const marker = useAtomValue(standingsAtom, (standingOf) => markerOf(standingOf(lead.id)))
  const placeId = useId()
  const markerId = useId()

  return (
    <ThreadMenuTrigger
      thread={lead}
      settled={[lead]}
      render={
        <li ref={arrival} data-shift-key={`settled:${lead.id}`} className="group/row relative" />
      }
    >
      <RowLink
        thread={lead}
        aria-describedby={marker === null ? placeId : `${placeId} ${markerId}`}
        className="flex-row items-center gap-2.5 p-2"
      >
        <Mark lead={lead.lead} className="size-8 rounded-lg [&>svg]:size-4" />
        <span className="flex min-w-0 flex-1 flex-col">
          <EditableThreadName
            thread={lead}
            inputClassName="font-semibold"
            className="truncate text-sm font-semibold"
          />
          <span id={placeId} className="truncate text-xs text-muted-foreground">
            {repositoryName(workplaceOf(lead))}
          </span>
        </span>
        <RowStanding thread={lead} marker={marker} markerId={markerId} renaming={renaming} />
      </RowLink>
      {!renaming && <BringBackButton thread={lead} />}
    </ThreadMenuTrigger>
  )
}

function RowStanding(props: {
  thread: Thread
  marker: StatusLabel | null
  markerId: string
  renaming: boolean
}) {
  const { thread, marker, renaming } = props

  return (
    <span
      className={cn(
        "flex shrink-0 text-xs text-muted-foreground",
        !renaming && hiddenUnderRowAction,
      )}
    >
      {marker === null ? (
        <Age at={thread.createdAt} className="tabular-nums" />
      ) : (
        <span
          key={marker.label}
          id={props.markerId}
          className={cn(
            "status-label flex items-center gap-1 font-medium transition-[opacity,filter] duration-200 ease-out starting:opacity-0 starting:blur-[2px]",
            marker.tone,
          )}
        >
          <StandingIcon look={marker} />
          {marker.label}
        </span>
      )}
    </span>
  )
}

function LeadRows(props: {
  leads: ReadonlyArray<ThreadWithLead>
  startedByLead: ReadonlyMap<string, ReadonlyArray<Thread>>
}) {
  const { leads, startedByLead } = props
  const folded = useAtomValue(foldedLeadsAtom)

  const expanded = useMemo(
    () => new Map([...startedByLead].filter(([id]) => !folded.has(id))),
    [startedByLead, folded],
  )

  const leadWindow = useThreadWindow(leads, leadKind, expanded)

  return (
    <ul ref={leadWindow.list} className="flex flex-col gap-0.5">
      {leadWindow.rows.map(({ thread: lead, ...position }) => (
        <LeadRow
          {...position}
          key={lead.id}
          lead={lead}
          started={startedByLead.get(lead.id) ?? []}
        />
      ))}
    </ul>
  )
}

function LeadRow(
  props: ThreadPosition & {
    lead: ThreadWithLead
    started: ReadonlyArray<Thread>
  },
) {
  const { lead, started } = props
  const arrival = useArrival<HTMLLIElement>(true, lead.id)
  const children = useThreadWindow(started, startedKind)
  const [folded, setFolded] = useAtom(foldedLeadsAtom)
  const open = !folded.has(lead.id)
  const renaming = useIsRenaming(lead.id)
  const summaryId = useId()
  const marker = useAtomValue(standingsAtom, (standingOf) => markerOf(standingOf(lead.id)))

  const stalled = useAtomValue(
    leadRequestsAtom(lead.id),
    (requests) => requests.asks.length - requests.waiting,
  )

  const waiting = useAtomValue(leadRequestsAtom(lead.id), (requests) => requests.waiting)
  const ready = useAtomValue(readyPullRequestCountAtom(lead.id))
  const needing = waiting + Number(marker === waitingLook)

  const working = useAtomValue(standingsAtom, (standingOf) =>
    started.reduce((count, { id }) => count + Number(isBusy(standingOf(id))), 0),
  )

  const counts = [
    { count: needing, label: "waiting on you", look: waitingLook },
    { count: stalled, label: "stalled", look: stalledLook },
    { count: ready, label: "ready", look: readyLook },
    { count: working, label: "working", look: workingLook },
  ].filter(({ count }) => count > 0)

  const ownMarker =
    marker === waitingLook || (needing + stalled > 0 && marker === turnEndingLooks.Done)
      ? null
      : marker

  const look = ownMarker ?? counts[0]?.look ?? null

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
      render={<li ref={arrival} {...rowAttributes(props, lead.id)} />}
      data-shift-key={lead.id}
    >
      <ThreadMenuTrigger
        thread={lead}
        render={
          <div className="relative flex items-center gap-2.5 rounded-lg p-2 hover:bg-accent has-[[aria-current=page]]:bg-accent" />
        }
      >
        {!renaming && (
          <Link
            to="/threads/$threadId"
            params={{ threadId: lead.id }}
            aria-label={lead.name}
            aria-describedby={summaryId}
            className="absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:focus-visible:ring-0"
          />
        )}
        <Mark lead={lead.lead} className="size-8 rounded-lg [&>svg]:size-4" />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-0.5">
            <EditableThreadName
              thread={lead}
              inputClassName="font-semibold"
              className="truncate text-sm font-semibold"
            />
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
            {counts.length > 0 && ownMarker !== null && (
              <span className="sr-only">{ownMarker.label} </span>
            )}
            {counts.map(({ count, label, look: counted }, index) => (
              <Fragment key={label}>
                {index > 0 && " · "}
                <span
                  className={cn(counted === stalledLook && ["status-label", counted.tone])}
                >{`${count} ${label}`}</span>
              </Fragment>
            ))}
            {counts.length === 0 && (ownMarker?.label ?? "All quiet")}
          </span>
        </div>
        {look !== null && <StandingIcon look={look} />}
      </ThreadMenuTrigger>
      {started.length > 0 && (
        <CollapsibleContent
          keepMounted
          render={<ul ref={children.list} />}
          aria-label={`Threads of ${lead.name}`}
          className="flex flex-col gap-0.5 pt-0.5"
        >
          {children.rows.map(({ thread, ...position }) => (
            <StartedRow {...position} key={thread.id} thread={thread} />
          ))}
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

const StartedRow = memo(function StartedRow(props: ThreadPosition & { thread: Thread }) {
  const { thread, ...position } = props

  return (
    <CompactThreadRow
      {...position}
      thread={thread}
      homeThreadId={thread.startedBy}
      className="pl-12.5"
      action={<SettleButton thread={thread} />}
    />
  )
})

function Origin(props: { id?: string; baseBranch: string | null }) {
  const Icon = props.baseBranch === null ? Folder : GitBranch

  return (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span id={props.id} className="min-w-0 flex-1 truncate">
        {props.baseBranch === null ? "in your folder" : `from ${props.baseBranch}`}
      </span>
    </>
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
        <span className="min-w-0 flex-1 truncate">
          {repositoryName(
            isLocalFolder(input.checkout) ? input.checkout : input.checkout.repository,
          )}
        </span>
        <span
          className={cn(
            "status-label flex shrink-0 items-center gap-1 font-medium",
            workingLook.tone,
          )}
        >
          <LoaderCircle
            aria-hidden
            className="size-3.5 shrink-0 animate-spin text-info motion-reduce:animate-none"
          />
          Starting
        </span>
      </span>
      <span className="truncate text-sm font-semibold text-muted-foreground">
        {readableText(input.message)}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Origin baseBranch={isLocalFolder(input.checkout) ? null : input.checkout.baseBranch} />
        <AgentHarnessIcon harness={input.harness} className="size-3 shrink-0" />
        <span className="sr-only">{harnessDefinitions[input.harness].name}</span>
      </span>
    </li>
  )
}

const ThreadRow = memo(function ThreadRow(
  props: ThreadPosition & {
    section: ThreadSection
    thread: Thread
    selection: SettledSelection | undefined
    startedBy: ThreadWithLead | undefined
  },
) {
  const { thread, startedBy, selection } = props
  const selected = selection?.ids.has(thread.id)
  const renaming = useIsRenaming(thread.id)

  const replacesStarting = useAtomValue(startingThreadsAtom, (starting) =>
    starting.some(({ threadId }) => threadId === thread.id),
  )

  const [arrives] = useState(!replacesStarting)
  const arrival = useArrival<HTMLLIElement>(arrives, thread.id)
  const repositoryId = useId()
  const leadId = useId()
  const markerId = useId()

  const { sandbox } = thread
  const sandboxText = sandbox === null ? null : sandboxLine(sandbox)
  const originId = useId()
  const harnessId = useId()
  const pullRequestId = useId()
  const pullRequests = useThreadPullRequests(thread.id)

  const marker = useAtomValue(standingsAtom, (standingOf) => markerOf(standingOf(thread.id)))

  return (
    <ThreadMenuTrigger
      thread={thread}
      settled={selection?.targetsOf(thread) ?? null}
      render={
        <li
          {...rowAttributes(props, thread.id)}
          ref={arrival}
          data-shift-key={`${props.section}:${thread.id}`}
          className="group/row relative"
        />
      }
    >
      <RowLink
        thread={thread}
        data-selected={selected || undefined}
        onClick={(event) => {
          if (!selection) return

          if (event.ctrlKey || event.metaKey || event.shiftKey) {
            event.preventDefault()
            selection.select(thread.id, event.shiftKey)
          } else selection.clear()
        }}
        onKeyDown={(event) => {
          if (!selection) return

          if (event.key === "Escape") selection.clear()

          if (event.key === " ") {
            event.preventDefault()

            if (!event.repeat) selection.select(thread.id, event.shiftKey)
          }
        }}
        aria-describedby={[
          ...(startedBy === undefined ? [] : [leadId]),
          repositoryId,
          ...(marker === null ? [] : [markerId]),
          originId,
          ...(pullRequests.length === 0 ? [] : [pullRequestId]),
          harnessId,
        ].join(" ")}
        className={cn(
          selection && "select-none",
          selected && "bg-primary/10 ring-1 ring-primary/60 ring-inset",
          sandbox !== null && isOutOfReach(sandbox.reach) && "opacity-60",
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {startedBy === undefined ? (
            <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <>
              <Mark lead={startedBy.lead} className="size-4" />
              <span id={leadId} className="shrink-0 font-medium">
                {startedBy.name}
              </span>
            </>
          )}
          <span id={repositoryId} className="min-w-0 flex-1 truncate">
            {selected && <span className="sr-only">Selected </span>}
            {repositoryName(workplaceOf(thread))}
          </span>
          <RowStanding thread={thread} marker={marker} markerId={markerId} renaming={renaming} />
        </span>
        <EditableThreadName
          thread={thread}
          inputClassName="font-semibold"
          className={cn(
            "truncate text-sm font-semibold",
            marker === workingLook && "text-muted-foreground",
          )}
        />
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {sandboxText === null ? (
            <Origin id={originId} baseBranch={thread.checkout?.baseBranch ?? null} />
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
            <ThreadPullRequestBadge id={pullRequestId} pullRequests={pullRequests} />
            <AgentHarnessIcon harness={thread.harness} className="size-3" />
            <span id={harnessId} className="sr-only">
              {harnessDefinitions[thread.harness].name}
            </span>
          </span>
        </span>
      </RowLink>
      {!renaming &&
        (selection ? <BringBackButton thread={thread} /> : <SettleButton thread={thread} />)}
    </ThreadMenuTrigger>
  )
})
