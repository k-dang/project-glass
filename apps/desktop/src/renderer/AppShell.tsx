import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  Link,
  type LinkOptions,
  Outlet,
  useBlocker,
  useMatch,
  useNavigate,
} from "@tanstack/react-router"
import { cn } from "cn"
import {
  LayoutDashboard,
  GitPullRequest,
  History,
  Inbox,
  ListOrdered,
  ListTodo,
  LoaderCircle,
  type LucideIcon,
  MessagesSquare,
  Search,
  Settings,
  Sparkles,
  SquarePen,
} from "lucide-react"
import { type ComponentType, type ReactNode, useContext, useEffect, useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { TooltipHint } from "@/components/ui/tooltip"
import { outbox, outboxProblem } from "./outbox"
import { backendReachableAtom } from "./backend"
import { type Action, useActions } from "./actions"
import { CommandMenu, commandMenuOpenAtom } from "./CommandMenu"
import { useStartThread } from "./threadsArea"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { globalChatOpenAtom, globalUnseenAtom } from "./globalChat"
import { harnessOutdatedAtom } from "./harnessVersions"
import { HistoryNav } from "./HistoryNav"
import { InboxBadge } from "./InboxCount"
import { inboxCountAtom } from "./inboxArea"
import { globalChatWaitingAtom, threadsNeedYouAtom } from "./needsYou"
import { NextControl, NextHint, useNextKey } from "./NextKey"
import {
  confirmLeave,
  discardPromptAtom,
  leavesPullRequest,
  leftPullRequestRoute,
  listSearchAtom,
  reviewsLinkAtom,
} from "./reviewsArea"
import { artifactViewAtom } from "./artifactView"
import { flushPlaces } from "./savedPlace"
import { RailResourceUsage, railResourceUsageAtom } from "./ResourceUsage"
import { ShellPanelSlot, ShellTitleSlot, useShellSlot } from "./shellSlots"
import { shortcutLabel } from "./shortcutLabel"
import { waitingLook } from "./standing"
import { ShortcutsDialog } from "./ShortcutsDialog"

const railLink =
  "relative flex size-9 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-black/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-black/[0.07] aria-[current=page]:text-foreground aria-pressed:bg-black/[0.07] aria-pressed:text-foreground dark:hover:bg-white/5 dark:aria-[current=page]:bg-white/10 dark:aria-pressed:bg-white/10"

type AreaLabel = "Dashboard" | "Inbox" | "Reviews" | "To-dos" | "Threads" | "Activity" | "Settings"

interface Area {
  readonly label: AreaLabel
  readonly icon: LucideIcon
  readonly link: LinkOptions
}

function useAreas(): ReadonlyArray<Area> {
  const reviewsLink = useAtomValue(reviewsLinkAtom)

  return [
    { label: "Dashboard", icon: LayoutDashboard, link: { to: "/dashboard" } },
    { label: "Inbox", icon: Inbox, link: { to: "/inbox" } },
    { label: "Reviews", icon: GitPullRequest, link: reviewsLink },
    { label: "To-dos", icon: ListTodo, link: { to: "/to-dos" } },
    { label: "Threads", icon: Sparkles, link: { to: "/threads" } },
    { label: "Activity", icon: History, link: { to: "/activity" } },
    { label: "Settings", icon: Settings, link: { to: "/settings" } },
  ]
}

function GlassMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-5", window.glass.testCopy && "text-[#f54900]")}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M8 13.5 13.5 8" />
      <path d="M10.5 16 16 10.5" opacity={0.5} />
    </svg>
  )
}

const loadGlobalChatDialog = () =>
  import("./GlobalChatDialog").then((module) => module.GlobalChatDialog)

const loadArtifactViewDialog = () =>
  import("./ArtifactViewDialog").then((module) => module.ArtifactViewDialog)

function LoadedWhenIdle(props: { load: () => Promise<ComponentType>; needed: boolean }) {
  const { load, needed } = props
  const [Loaded, setLoaded] = useState<ComponentType>()

  useEffect(() => {
    const show = () => void load().then((component) => setLoaded(() => component))

    if (needed) show()

    const idle = requestIdleCallback(show)

    return () => cancelIdleCallback(idle)
  }, [load, needed])

  return Loaded && <Loaded />
}

export function AppShell() {
  useAtomValue(outbox)
  const registry = useContext(RegistryContext)
  const areas = useAreas()
  const navigate = useNavigate()
  const startThread = useStartThread()
  const [chatting, setChatting] = useAtom(globalChatOpenAtom)
  const viewsArtifact = useAtomValue(artifactViewAtom).shown !== null

  const current = useMatch({ from: "/reviews/$owner/$repo/$number", shouldThrow: false })?.params

  useEffect(() => () => flushPlaces(registry), [registry])

  const toggleChatting = () => setChatting((open) => !open)

  const viewQueue = () =>
    void navigate({ to: "/reviews", search: { ...registry.get(listSearchAtom), list: "queue" } })

  useActions([
    ...areas.map(({ label, icon, link }, index): Action => ({
      id: `go-to-${label}`,
      title: label,
      group: "Go to",
      icon,
      shortcut: { key: `${index + 1}`, mod: true, allowInEditable: true },
      run: () => void navigate(link),
    })),
    {
      id: "go-to-queue",
      title: "Queue",
      group: "Go to",
      icon: ListOrdered,
      keywords: ["reviews"],
      run: viewQueue,
    },
    {
      id: "new-thread",
      title: "New Thread",
      group: "Thread",
      icon: SquarePen,
      shortcut: { key: "n", mod: true, allowInEditable: true },
      run: () => void navigate({ to: "/threads/new" }),
    },
    {
      id: "global-chat",
      title: chatting ? "Close the Global chat" : "Open the Global chat",
      group: "Glass",
      icon: MessagesSquare,
      shortcut: { key: "j", mod: true, allowInEditable: true, allowInDialog: true },
      run: toggleChatting,
    },
  ])

  useNextKey()

  useBlocker({
    enableBeforeUnload: false,
    shouldBlockFn: async ({ current: from, next }) => {
      if (leftPullRequestRoute(from, next)) flushPlaces(registry)

      return leavesPullRequest(registry, next) && !(await confirmLeave(registry))
    },
  })

  return (
    <div className="relative flex h-screen flex-col overflow-clip">
      <Frame
        rail={<AreaRail areas={areas} chatting={chatting} onToggleChatting={toggleChatting} />}
      />
      <LoadedWhenIdle load={loadGlobalChatDialog} needed={chatting} />
      <LoadedWhenIdle load={loadArtifactViewDialog} needed={viewsArtifact} />
      <CommandMenu
        current={current}
        onOpen={(ref) => void navigate({ to: "/reviews/$owner/$repo/$number", params: ref })}
        onOpenThread={(threadId) =>
          void navigate({ to: "/threads/$threadId", params: { threadId } })
        }
        onStartThread={startThread}
        onViewQueue={viewQueue}
      />
      <DiscardDialog />
      <ShortcutsDialog />
      <NextHint />
    </div>
  )
}

function Frame(props: { rail: ReactNode }) {
  const showsResourceUsage = useAtomValue(railResourceUsageAtom)

  const [panelSlot, attachPanelSlot] = useShellSlot()
  const [titleSlot, attachTitleSlot] = useShellSlot()

  return (
    <div className="flex min-h-0 flex-1 bg-chrome">
      <aside className="flex w-14 shrink-0 flex-col items-center gap-2 pb-3">
        <div className="title-strip title-strip-below-controls flex w-full shrink-0 items-center justify-center">
          <span className="flex size-9 items-center justify-center [app-region:no-drag]">
            <GlassMark />
          </span>
        </div>
        {props.rail}
      </aside>
      <div ref={attachPanelSlot} className="contents" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="title-strip title-strip-clear-controls flex shrink-0 items-center pl-[max(0px,calc(env(titlebar-area-x,0px)-3.5rem))]">
          <HistoryNav />
          <NextControl />
          <div ref={attachTitleSlot} className="contents" />
        </div>
        <div
          className={cn(
            "mr-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-sm",
            !showsResourceUsage && "mb-2",
          )}
        >
          <ShellPanelSlot value={panelSlot}>
            <ShellTitleSlot value={titleSlot}>
              <Reconnecting />
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <Outlet />
              </div>
            </ShellTitleSlot>
          </ShellPanelSlot>
        </div>
        {showsResourceUsage && <RailResourceUsage />}
      </div>
    </div>
  )
}

function RailDot(props: { id: string; label: string }) {
  return (
    <span id={props.id} className="absolute top-1 right-1 size-2 rounded-full bg-primary">
      <span className="sr-only">{props.label}</span>
    </span>
  )
}

function AreaRail(props: {
  areas: ReadonlyArray<Area>
  chatting: boolean
  onToggleChatting: () => void
}) {
  const railId = useId()
  const setCommandMenuOpen = useAtomSet(commandMenuOpenAtom)
  const inboxWaiting = Option.getOrElse(useAtomValue(inboxCountAtom), () => 0)
  const threadsNeedYou = useAtomValue(threadsNeedYouAtom)
  const harnessOutdated = useAtomValue(harnessOutdatedAtom)
  const chatDotId = useId()
  const chatWaiting = useAtomValue(globalChatWaitingAtom)
  const unseen = Option.getOrNull(AsyncResult.value(useAtomValue(globalUnseenAtom)))
  const chatNews = chatWaiting ? waitingLook.label : unseen && "Unread reply"
  const chatDot = props.chatting ? null : chatNews

  const markId = (label: AreaLabel) => `${railId}-${label}`

  const marks: Partial<Record<AreaLabel, ReactNode>> = {
    Inbox: inboxWaiting > 0 && <InboxBadge id={markId("Inbox")} count={inboxWaiting} />,
    Threads: threadsNeedYou && <RailDot id={markId("Threads")} label="Needs you" />,
    Settings: harnessOutdated && (
      <RailDot id={markId("Settings")} label="Agent harness upgrade available" />
    ),
  }

  return (
    <>
      <TooltipHint content="Command menu" shortcut={shortcutLabel("K")} side="right">
        <Button
          variant="bare"
          aria-label="Command menu"
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+K Control+K"
          className={railLink}
          onClick={() => setCommandMenuOpen(true)}
        >
          <Search className="size-4" aria-hidden />
        </Button>
      </TooltipHint>
      <nav aria-label="App areas" className="flex w-full flex-1 flex-col items-center gap-2">
        {props.areas.map(({ label, icon: Icon, link }, index) => (
          <TooltipHint key={label} content={label} side="right">
            <Link
              {...link}
              activeOptions={{ includeSearch: false }}
              aria-label={label}
              aria-describedby={marks[label] ? markId(label) : undefined}
              aria-keyshortcuts={`Meta+${index + 1} Control+${index + 1}`}
              className={cn(railLink, label === "Activity" && "mt-auto")}
            >
              <Icon className="size-4" aria-hidden />
              {marks[label]}
            </Link>
          </TooltipHint>
        ))}
      </nav>
      <TooltipHint content="Global chat" shortcut={shortcutLabel("J")} side="right">
        <Toggle
          variant="bare"
          aria-label="Global chat"
          aria-describedby={chatDot ? chatDotId : undefined}
          pressed={props.chatting}
          aria-keyshortcuts="Meta+J Control+J"
          className={railLink}
          onPressedChange={props.onToggleChatting}
        >
          <MessagesSquare className="size-4" aria-hidden />
          {chatDot && <RailDot id={chatDotId} label={chatDot} />}
        </Toggle>
      </TooltipHint>
    </>
  )
}

function Reconnecting() {
  const reachable = useAtomValue(backendReachableAtom)

  if (useAtomValue(outboxProblem))
    return <output>Glass couldn’t access pending messages. Reopen Glass to retry.</output>

  if (reachable) return null

  return (
    <output className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-6 py-2 text-sm text-foreground opacity-100 transition-opacity duration-160 ease-out starting:opacity-75 motion-reduce:duration-100 motion-reduce:starting:opacity-95">
      <LoaderCircle className="size-4 animate-spin" aria-hidden />
      Reconnecting to Glass's backend…
    </output>
  )
}

function DiscardDialog() {
  const prompt = useAtomValue(discardPromptAtom)

  return (
    <ConfirmationDialog
      open={prompt !== null}
      title="Discard unpublished feedback?"
      description={prompt?.description ?? ""}
      confirmLabel="Discard feedback"
      onConfirm={() => prompt?.answer(true)}
      onCancel={() => prompt?.answer(false)}
    />
  )
}
