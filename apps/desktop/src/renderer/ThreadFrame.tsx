import { useAtom, useAtomValue } from "@effect/atom-react"
import {
  referenceKey,
  type ThreadCheckout,
  type ThreadPlace,
  type ThreadPullRequest,
  type LocalFolder,
  workplaceOf,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, Result } from "effect"
import {
  ChevronDown,
  ChevronUp,
  FolderGit2,
  GitBranch,
  Package,
  PanelRightClose,
  PanelRightOpen,
  PanelTop,
} from "lucide-react"
import {
  createContext,
  type ReactNode,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { createPortal } from "react-dom"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { InBackground } from "./inBackground"
import {
  currentPullRequest,
  isOpen,
  pullRequestLabel,
  PullRequestLink,
  PullRequestStatusIcon,
  ThreadPullRequestLink,
} from "./ThreadPullRequest"
import { PullRequestSubscriptionToggle } from "./ThreadSubscriptions"
import { ShellTitleSlot, useShellSlotHost } from "./shellSlots"
import { threadDetailsPinnedAtom, placeIcons, placeNames, repositoryName } from "./threadsArea"

const fact =
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-sm px-2 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0"

export const actionRow = "text-left outline-none hover:bg-accent focus-visible:bg-accent"

const wideWindow = window.matchMedia("(min-width: 1200px)")

const subscribeToWidth = (onChange: () => void) => {
  wideWindow.addEventListener("change", onChange)

  return () => wideWindow.removeEventListener("change", onChange)
}

const isWide = () => wideWindow.matches

const ClosePopover = createContext<() => void>(() => {})

interface Island {
  id: string
  rows: HTMLElement | null
  claim: () => () => void
}

const DetailsIsland = createContext<Island | null>(null)

export function ThreadDetailsIsland(props: { children: ReactNode }) {
  const pinned = useAtomValue(threadDetailsPinnedAtom)
  const [claims, setClaims] = useState(0)
  const [rows, setRows] = useState<HTMLElement | null>(null)
  const id = useId()

  const claim = () => {
    setClaims((count) => count + 1)

    return () => setClaims((count) => count - 1)
  }

  const island = { id, rows, claim }

  useLayoutEffect(() => {
    const aside = rows?.parentElement

    if (rows === null || aside == null) return undefined

    const observer = new ResizeObserver(() => {
      aside.style.height = rows.offsetHeight > 0 ? `${rows.offsetHeight}px` : ""
    })

    observer.observe(rows)

    return () => observer.disconnect()
  }, [rows])

  return (
    <DetailsIsland value={island}>
      {props.children}
      <aside
        id={id}
        aria-label="Details"
        hidden={claims === 0}
        data-open={pinned}
        aria-hidden={!pinned}
        inert={!pinned}
        className="pinned-details-motion no-scrollbar [:active-view-transition-type(start-thread)_&]:data-[open=true]:[view-transition-name:thread-details] absolute top-2 right-4 z-10 max-h-[calc(100%-1rem)] w-64 overflow-y-auto rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10"
      >
        <div ref={setRows} className="p-1" />
      </aside>
    </DetailsIsland>
  )
}

export interface Details {
  place: ThreadPlace
  checkout: ThreadCheckout | null
  usersFolder: LocalFolder | null
  branch: string | undefined
  pullRequests: ReadonlyArray<ThreadPullRequest>
  subscriptions: ReactNode
  localSkills: boolean
  actions: ReactNode
}

export function ThreadFrame(props: {
  label: string
  className?: string
  heading: ReactNode
  details: Details | null
  sidePanel?: { open: boolean; onToggle: () => void; beside: HTMLElement | null }
  children: ReactNode
}) {
  const wide = useSyncExternalStore(subscribeToWidth, isWide)
  const [pinned, setPinned] = useAtom(threadDetailsPinnedAtom)
  const island = use(DetailsIsland)
  const background = use(InBackground)
  const { details, sidePanel } = props
  const rows = island?.rows ?? null
  const pins = !background && rows !== null && details !== null && wide && sidePanel?.open === false
  const pinnedLabel = pinned ? "Hide details" : "Show details"
  const titleSlot = useShellSlotHost(ShellTitleSlot)

  useLayoutEffect(() => (pins ? island?.claim() : undefined), [pins, island])

  const header = (
    <header className="flex min-w-0 flex-auto items-center gap-2 pr-3 pl-2 text-sm">
      <div className="flex min-w-0 flex-1 items-center gap-2">{props.heading}</div>
      {details !== null && <ThreadPullRequestLink pullRequests={details.pullRequests} />}
      {details !== null &&
        (pins ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={pinnedLabel}
            aria-expanded={pinned}
            aria-controls={island?.id}
            onClick={() => setPinned((open) => !open)}
          >
            <PanelTop aria-hidden />
          </Button>
        ) : (
          <DetailsPopover details={details} />
        ))}
      {sidePanel !== undefined && (
        <AbovePanel panel={sidePanel.beside}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={sidePanel.open ? "Hide side panel" : "Show side panel"}
            aria-expanded={sidePanel.open}
            onClick={sidePanel.onToggle}
          >
            {sidePanel.open ? <PanelRightClose aria-hidden /> : <PanelRightOpen aria-hidden />}
          </Button>
        </AbovePanel>
      )}
    </header>
  )

  return (
    <section
      aria-label={props.label}
      className={cn("flex min-h-0 flex-1 flex-col", props.className)}
    >
      {!background && createPortal(header, titleSlot)}
      {pins && pinned && createPortal(<ThreadDetails {...details} />, rows)}
      <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">{props.children}</div>
    </section>
  )
}

function AbovePanel(props: { panel: HTMLElement | null; children: ReactNode }) {
  const { panel } = props
  const area = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = area.current

    if (panel === null || element === null) return undefined

    const observer = new ResizeObserver(() => {
      element.style.width = ""
      const width = element.getBoundingClientRect().right - panel.getBoundingClientRect().left
      element.style.width = `${width}px`
    })

    observer.observe(panel)

    return () => {
      observer.disconnect()
      element.style.width = ""
    }
  }, [panel])

  return (
    <div ref={area} className="flex min-w-max shrink-0 justify-end">
      {props.children}
    </div>
  )
}

function DetailsPopover(props: { details: Details }) {
  const [open, setOpen] = useState(false)
  const [instant, setInstant] = useState(false)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)

        if (next) setInstant(false)
      }}
    >
      <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Details" />}>
        <PanelTop aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className={cn("w-64 gap-0 p-1", instant && "data-ending-style:transition-none")}
      >
        <ClosePopover
          value={() => {
            setInstant(true)
            setOpen(false)
          }}
        >
          <ThreadDetails {...props.details} />
        </ClosePopover>
      </PopoverContent>
    </Popover>
  )
}

function ThreadDetails(props: Details) {
  const PlaceIcon = placeIcons[props.place._tag]

  return (
    <>
      <div className={fact}>
        <PlaceIcon aria-hidden className="text-muted-foreground" />
        {placeNames[props.place._tag]}
      </div>
      <div className={fact}>
        <FolderGit2 aria-hidden className="text-muted-foreground" />
        <span className="truncate">{repositoryName(workplaceOf(props))}</span>
      </div>
      {props.checkout !== null && (
        <>
          <div className="-mx-1 my-1 border-t" />
          <div className={fact}>
            <GitBranch aria-hidden className="text-muted-foreground" />
            {props.branch !== undefined && <span className="truncate">{props.branch}</span>}
            <span className="ml-auto shrink-0 text-muted-foreground">
              from {props.checkout.baseBranch}
            </span>
          </div>
          <DetailsPullRequests pullRequests={props.pullRequests} />
        </>
      )}
      {props.subscriptions}
      {props.localSkills && (
        <div className={fact}>
          <Package aria-hidden className="text-muted-foreground" />
          <span className="truncate">Local skills</span>
        </div>
      )}
      {props.actions}
    </>
  )
}

const detailsRow = (pullRequest: ThreadPullRequest) => (
  <div key={referenceKey(pullRequest.ref)} className="flex items-center">
    <DetailsPullRequestLink pullRequest={pullRequest} />
    {isOpen(pullRequest) && <PullRequestSubscriptionToggle pullRequest={pullRequest} />}
  </div>
)

function DetailsPullRequests(props: { pullRequests: ReadonlyArray<ThreadPullRequest> }) {
  const [showsAll, setShowsAll] = useState(false)
  const current = currentPullRequest(props.pullRequests)

  const [shown, folded] = Arr.partition(props.pullRequests, (pullRequest) =>
    isOpen(pullRequest) || pullRequest === current
      ? Result.succeed(pullRequest)
      : Result.fail(pullRequest),
  )

  return (
    <>
      {shown.map(detailsRow)}
      {folded.length > 0 && (
        <Collapsible open={showsAll} onOpenChange={setShowsAll}>
          <CollapsibleContent>{folded.map(detailsRow)}</CollapsibleContent>
          <CollapsibleTrigger className={cn(fact, actionRow, "text-muted-foreground")}>
            {showsAll ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
            {showsAll ? "Show less" : `Show ${folded.length} more`}
          </CollapsibleTrigger>
        </Collapsible>
      )}
    </>
  )
}

function DetailsPullRequestLink(props: { pullRequest: ThreadPullRequest }) {
  const close = use(ClosePopover)
  const { pullRequest } = props

  return (
    <PullRequestLink
      href={pullRequest.url}
      pullRequest={pullRequest.ref}
      onClick={close}
      aria-label={`${pullRequest.title}, ${pullRequestLabel(pullRequest)}`}
      className={cn(fact, actionRow)}
    >
      <PullRequestStatusIcon state={pullRequest.state} className="size-3.5" />
      <span className="truncate">{pullRequest.title}</span>
      <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
        #{pullRequest.ref.number}
      </span>
    </PullRequestLink>
  )
}

export function ThreadDetailsAction(props: { onNavigate: () => void; children: ReactNode }) {
  const close = use(ClosePopover)

  return (
    <Button
      variant="bare"
      onClick={() => {
        close()
        props.onNavigate()
      }}
      className={cn(fact, actionRow)}
    >
      {props.children}
    </Button>
  )
}
