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
  PanelRightClose,
  PanelRightOpen,
  PanelTop,
} from "lucide-react"
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { createPortal, flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Toggle } from "@/components/ui/toggle"
import { TooltipHint } from "@/components/ui/tooltip"
import { ChatArea } from "./ChatArea"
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
import { shortcutLabel } from "./shortcutLabel"
import { threadDetailsPinnedAtom, placeIcons, placeNames, repositoryName } from "./threadsArea"

const fact =
  "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0"

export const actionRow = "text-left outline-none hover:bg-accent focus-visible:bg-accent"

const ClosePopover = createContext<() => void>(() => {})

interface DetailsCard {
  id: string
  details: Details | null
  onFits: (fits: boolean) => void
  button: RefObject<HTMLButtonElement | null>
}

const DetailsCorner = (props: { id: string }) => (
  <span id={props.id} aria-hidden className="absolute top-3 right-3" />
)

const chatCorner = (cardId: string) => `${cardId}-chat-corner`

const frameCorner = (cardId: string) => `${cardId}-frame-corner`

const DetailsCard = createContext<DetailsCard | null>(null)

const cardFits = (card: HTMLElement) =>
  getComputedStyle(card).getPropertyValue("--details-fits") !== ""

export function ChatBesideDetails(props: { children: ReactNode }) {
  const card = use(DetailsCard)

  if (card === null) throw new Error("The Details card must be inside a ThreadFrame")

  const pinned = useAtomValue(threadDetailsPinnedAtom)
  const background = use(InBackground)
  const chat = useRef<HTMLDivElement>(null)
  const aside = useRef<HTMLElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const { onFits, button } = card

  useLayoutEffect(() => {
    const area = chat.current
    const element = aside.current
    const content = rows.current

    if (background || area === null || element === null || content === null) return undefined

    let fits = cardFits(element)
    onFits(fits)

    const observer = new ResizeObserver(() => {
      const fitted = fits
      fits = cardFits(element)

      if (!fits && element.contains(document.activeElement)) button.current?.focus()

      if (fits !== fitted) flushSync(() => onFits(fits))

      element.style.height = `${content.offsetHeight}px`

      if (!fits) delete area.dataset.slides
      else if (area.dataset.slides === undefined) {
        area.getBoundingClientRect()
        area.dataset.slides = ""
      }
    })

    const keepFocus = (event: FocusEvent) => {
      if (event.relatedTarget === null && !cardFits(element)) button.current?.focus()
    }

    element.addEventListener("focusout", keepFocus)
    observer.observe(area)
    observer.observe(content)

    return () => {
      observer.disconnect()
      element.removeEventListener("focusout", keepFocus)
      delete area.dataset.slides
    }
  }, [background, onFits, button])

  return (
    <ChatArea ref={chat} detailsOpen={pinned}>
      {props.children}
      <DetailsCorner id={chatCorner(card.id)} />
      <aside
        ref={aside}
        id={card.id}
        aria-label="Details"
        data-open={pinned}
        aria-hidden={!pinned}
        inert={!pinned}
        className={cn(
          "pinned-details-motion no-scrollbar absolute top-3 right-3 z-10 max-h-[calc(100%-1.5rem)] w-64 overflow-y-auto rounded-xl bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/20",
          !background &&
            "[:active-view-transition-type(start-thread)_&]:data-[open=true]:[view-transition-name:thread-details]",
        )}
      >
        <div ref={rows}>
          {pinned && card.details !== null && <ThreadDetails {...card.details} />}
        </div>
      </aside>
    </ChatArea>
  )
}

export interface Details {
  isLead: boolean
  place: ThreadPlace
  checkout: ThreadCheckout | null
  usersFolder: LocalFolder | null
  branch: string | undefined
  pullRequests: ReadonlyArray<ThreadPullRequest>
  subscriptions: ReactNode
  changesAction: ReactNode
  actions: ReactNode
}

export function ThreadFrame(props: {
  label: string
  className?: string
  heading: ReactNode
  details: Details | null
  sidePanel?: {
    open: boolean
    onToggle: () => void
    element: HTMLElement | null
    chatHidden: boolean
  }
  children: ReactNode
}) {
  const [fits, setFits] = useState(false)
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const background = use(InBackground)
  const { details, sidePanel } = props
  const panelLabel = sidePanel?.open ? "Hide side panel" : "Show side panel"
  const titleSlot = useShellSlotHost(ShellTitleSlot)

  const header = (
    <header className="flex min-w-0 flex-auto items-center gap-2 pr-3 pl-2 text-sm">
      <div className="flex min-w-0 flex-1 items-center gap-2">{props.heading}</div>
      {details !== null && <ThreadPullRequestLink pullRequests={details.pullRequests} />}
      {details !== null && (
        <DetailsButton
          ref={button}
          details={details}
          cardId={id}
          fits={fits}
          corner={sidePanel?.chatHidden ? frameCorner(id) : chatCorner(id)}
        />
      )}
      {sidePanel !== undefined && (
        <AbovePanel panel={sidePanel.chatHidden ? null : sidePanel.element}>
          <TooltipHint content={panelLabel} shortcut={shortcutLabel("D")} side="bottom">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={panelLabel}
              aria-keyshortcuts="Meta+D Control+D"
              aria-expanded={sidePanel.open}
              onClick={sidePanel.onToggle}
            >
              {sidePanel.open ? <PanelRightClose aria-hidden /> : <PanelRightOpen aria-hidden />}
            </Button>
          </TooltipHint>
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
      <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
        <DetailsCard
          value={{ id, details: fits && !background ? details : null, onFits: setFits, button }}
        >
          {props.children}
        </DetailsCard>
        <DetailsCorner id={frameCorner(id)} />
      </div>
    </section>
  )
}

const CARD_MARGIN = 12

const PANEL_BORDER = 1

const HEADER_GAP = 8

const DETAILS_BUTTON_INSET = CARD_MARGIN + PANEL_BORDER - HEADER_GAP

function AbovePanel(props: { panel: HTMLElement | null; children: ReactNode }) {
  const { panel } = props
  const area = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = area.current

    if (panel === null || element === null) return undefined

    const observer = new ResizeObserver(() => {
      element.style.width = ""
      const width = element.getBoundingClientRect().right - panel.getBoundingClientRect().left
      element.style.width = `${width + DETAILS_BUTTON_INSET}px`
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

const hidingReasons: ReadonlySet<string> = new Set(["trigger-press", "outside-press", "escape-key"])

function DetailsButton(props: {
  ref: RefObject<HTMLButtonElement | null>
  details: Details
  cardId: string
  fits: boolean
  corner: string
}) {
  const { details, cardId, fits } = props
  const [pinned, setPinned] = useAtom(threadDetailsPinnedAtom)
  const [popped, setPopped] = useState(false)
  const [instant, setInstant] = useState(false)

  if (fits && popped) setPopped(false)

  const shown = fits ? pinned : popped

  return (
    <Popover
      open={popped}
      onOpenChange={(open, change) => {
        if (fits) {
          change.cancel()
          setPinned(!pinned)

          return
        }

        if (open) setPinned(true)
        else if (hidingReasons.has(change.reason)) setPinned(false)

        setPopped(open)
        setInstant(false)
      }}
    >
      <PopoverTrigger
        ref={props.ref}
        aria-label="Details"
        render={(trigger) => (
          <Toggle
            {...trigger}
            {...(fits && {
              "aria-haspopup": undefined,
              "aria-expanded": undefined,
              "aria-controls": cardId,
            })}
            size="sm"
            pressed={shown}
            className="w-7 px-0 hover:bg-black/5 aria-pressed:bg-black/[0.07] dark:hover:bg-white/5 dark:aria-pressed:bg-white/10 [&_svg:not([class*='size-'])]:size-4"
          />
        )}
      >
        <PanelTop aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        anchor={`#${props.corner}`}
        align="end"
        sideOffset={0}
        finalFocus={() =>
          document.activeElement instanceof HTMLElement ? document.activeElement : null
        }
        className={cn(
          "w-64 gap-0 rounded-xl p-0 ring-foreground/20",
          instant && "data-ending-style:transition-none",
        )}
      >
        <ClosePopover
          value={() => {
            setInstant(true)
            setPopped(false)
          }}
        >
          <ThreadDetails {...details} />
        </ClosePopover>
      </PopoverContent>
    </Popover>
  )
}

function DetailsSection(props: { children: ReactNode }) {
  return (
    <div className="border-t border-foreground/10 p-1.5 first:border-t-0 empty:hidden">
      {props.children}
    </div>
  )
}

function ThreadDetails(props: Details) {
  const PlaceIcon = placeIcons[props.place._tag]

  return (
    <>
      <DetailsSection>
        <div className={cn(fact, "text-muted-foreground")}>
          <PlaceIcon aria-hidden />
          {placeNames[props.place._tag]}
        </div>
        <div className={cn(fact, "text-muted-foreground")}>
          <FolderGit2 aria-hidden />
          <span className="truncate">{repositoryName(workplaceOf(props))}</span>
        </div>
      </DetailsSection>
      <DetailsSection>
        {props.checkout !== null && (
          <>
            {!props.isLead && (
              <div className={fact}>
                <GitBranch aria-hidden className="text-muted-foreground" />
                {props.branch !== undefined && (
                  <span className="truncate font-medium">{props.branch}</span>
                )}
                <span className="ml-auto shrink-0 text-muted-foreground">
                  from {props.checkout.baseBranch}
                </span>
              </div>
            )}
            <DetailsPullRequests pullRequests={props.pullRequests} />
          </>
        )}
        {!props.isLead && props.changesAction}
      </DetailsSection>
      <DetailsSection>{props.subscriptions}</DetailsSection>
      <DetailsSection>{props.actions}</DetailsSection>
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
      <span className="truncate font-medium">{pullRequest.title}</span>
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
