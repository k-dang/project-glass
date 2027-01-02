import { RegistryContext, useAtomSet, useAtomSubscribe, useAtomValue } from "@effect/atom-react"
import {
  isGone,
  mentionLink,
  type PullRequestRef,
  type Quote,
  referenceKey,
  referenceText,
  type Thread,
} from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { Array as Arr, Match, Option, Predicate, Result } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  FileDiff,
  GitPullRequest,
  Globe,
  LayoutList,
  MessagesSquare,
  Pin,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react"
import { memo, use, useContext, useEffect, useLayoutEffect, useState } from "react"
import { useMountWatch } from "./rendererEvents"
import { ChangesPane, ThreadLineCounts } from "./ThreadChanges"
import { ChatBesideDetails, ThreadDetailsAction, ThreadFrame } from "./ThreadFrame"
import { useOpenTarget } from "./HighlightCards"
import { highlightCount, HighlightsPane, useHighlights } from "./HighlightsPane"
import { ThreadName } from "./ThreadName"
import { LeadPane } from "./LeadPane"
import { isLead, LeadTitle, StartedByLink } from "./Leads"
import { currentPullRequest, PullRequestPanes, useThreadPullRequests } from "./ThreadPullRequest"
import { leadPaneWidthAtom, SidePanelLayout, SidePanelMain, threadPaneWidthAtom } from "./SidePanel"
import {
  closePane,
  openPane,
  type Pane,
  paneId,
  requestedPaneAtom,
  selectPane,
  showChat,
  shownPane,
  type SidePanelState,
  togglePanel,
} from "./sidePanelState"
import { type PaneTab, TabbedSidePanel } from "./TabbedSidePanel"
import { fileName } from "./fileName"
import { ThreadSubscriptions } from "./ThreadSubscriptions"
import { PullRequestPane } from "./PullRequestPane"
import { useFinishedState } from "./finishedPullRequests"
import { type PaneChoice, PanePicker } from "./PanePicker"
import { PreloadPullRequest } from "./preloadPullRequest"
import {
  pendingChanges,
  threadChangesAtom,
  ThreadChangesKey,
  threadsAtom,
  threadsPanelOverlayAtom,
} from "./threadsArea"
import { threadAtoms, ThreadAtomsContext, useActiveTranscriptAtom } from "./thread"
import { SideChatPane, WaitingSideChats } from "./SideChatPane"
import {
  closeSideChat,
  openSideChat,
  shownSideChatAtom,
  sideChatsAtom,
  waitsOnUser,
} from "./sideChats"
import { addToUnsent } from "./composer"
import { rememberPlace } from "./savedPlace"
import { type Action, useActions } from "./actions"
import { BrowserLinks, BrowserPane } from "./BrowserPane"
import { endedTurnsStateAtom, fileIcon, FileLinks, FilePane, useFileLinks } from "./ThreadFiles"
import { InBackground, KeptView } from "./inBackground"
import { ThreadSubagents } from "./ThreadSubagents"
import { MarkTurnSeen, ThreadChat, TranscriptProblem } from "./ThreadChat"

const paneLooks = {
  lead: { label: "Lead", icon: LayoutList },
  changes: { label: "Changes", icon: FileDiff },
  highlights: { label: "Highlights", icon: Pin },
  browser: { label: "Browser", icon: Globe },
  sideChat: { label: "Side chat", icon: MessagesSquare },
}

const KEPT_THREADS = 8

function useKeptThreads(shown: string | null, listed: ReadonlyArray<Thread>) {
  const [kept, setKept] = useState<ReadonlyArray<string>>([])

  if (shown !== null && kept[0] !== shown)
    setKept(
      [
        shown,
        ...kept.filter((id) => id !== shown && listed.some((thread) => thread.id === id)),
      ].slice(0, KEPT_THREADS),
    )

  return kept
}

const detailsAction = ({ id, label, icon: Icon, detail, open }: PaneChoice) => (
  <ThreadDetailsAction key={id} onNavigate={open}>
    <Icon aria-hidden className="text-muted-foreground" />
    <span className="truncate font-medium">{label}</span>
    {detail}
  </ThreadDetailsAction>
)

export function ThreadViews(props: { threadId: string | null }) {
  const threads = useAtomValue(threadsAtom)
  const listed = Option.getOrElse(AsyncResult.value(threads), () => [])
  const linked = listed.find(({ id }) => id === props.threadId)
  const threadId = linked?.sideChat?.of ?? props.threadId
  const linkedSideChat = linked?.sideChat ? linked.id : null
  const listedShown = threadId !== null && listed.some(({ id }) => id === threadId)
  const byRecency = useKeptThreads(listedShown ? threadId : null, listed)
  const renderOrder = byRecency.toSorted()
  const registry = useContext(RegistryContext)

  useMountWatch("ThreadViews", null)

  useEffect(() => {
    if (listedShown) rememberPlace(registry, { area: "threads", threadId })
  }, [registry, listedShown, threadId])

  const navigate = useNavigate()

  useEffect(() => {
    if (threadId === null || linkedSideChat === null) return

    registry.set(requestedPaneAtom(threadId), { kind: "sideChat", threadId: linkedSideChat })
    void navigate({ to: "/threads/$threadId", params: { threadId }, replace: true })
  }, [registry, navigate, threadId, linkedSideChat])

  return (
    <>
      {threadId !== null && !listedShown && (
        <ThreadFrame
          label="Thread"
          heading={<h1 className="truncate font-medium">Thread</h1>}
          details={null}
        >
          {AsyncResult.isSuccess(threads) && (
            <p className="p-6 text-sm text-muted-foreground">
              This Thread is gone. Pick another Thread or start a new one.
            </p>
          )}
        </ThreadFrame>
      )}
      {renderOrder.flatMap((id) => {
        const thread = listed.find((listedThread) => listedThread.id === id)
        const starter = listed.find((listedThread) => listedThread.id === thread?.startedBy)

        return thread === undefined
          ? []
          : [
              <KeptView key={id} shown={id === threadId}>
                <OpenThread thread={thread} startedBy={starter} />
              </KeptView>,
            ]
      })}
    </>
  )
}

const OpenThread = memo(function OpenThread(props: {
  thread: Thread
  startedBy: Thread | undefined
}) {
  const { thread, startedBy } = props
  const background = use(InBackground)
  const atoms = threadAtoms(thread.id)
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const ended = useAtomValue(endedTurnsStateAtom(activeTranscript))

  useMountWatch("OpenThread", thread.id)

  const [panel, setPanel] = useState<SidePanelState>(() => {
    const closed = { open: false, panes: [], recent: [] }

    return thread.lead === null ? closed : openPane(closed, { kind: "lead" })
  })

  const [panelElement, setPanelElement] = useState<HTMLElement | null>(null)

  const pane = shownPane(panel)

  const registry = use(RegistryContext)

  const changes = ended.initial
    ? pendingChanges
    : threadChangesAtom(new ThreadChangesKey({ threadId: thread.id, lastEnded: ended.lastEnded }))

  const reopensChanges = !panel.open && panel.panes.some(({ kind }) => kind === "changes")

  const show = (next: Pane) => {
    if (next.kind === "changes" || reopensChanges) registry.refresh(changes)

    setPanel((current) => openPane(current, next))
  }

  const requestPane = useAtomSet(requestedPaneAtom(thread.id))

  useAtomSubscribe(
    requestedPaneAtom(thread.id),
    (requested) => {
      if (requested === null) return

      requestPane(null)
      setPanel((current) =>
        requested === "chat" ? showChat(current) : openPane(current, requested),
      )
    },
    { immediate: true },
  )

  if (background && panel.panes.some(({ kind }) => kind === "browser"))
    setPanel(closePane(panel, "browser"))

  const local = Predicate.isTagged(thread.place, "local")
  const openTarget = useOpenTarget(thread, (path) => show({ kind: "file", path }))
  const browserLinks = { open: openTarget }
  const fileLinks = useFileLinks(thread.id, ended.endedTurns, ended.loaded, openTarget)

  const openPullRequestPane = (pullRequest: PullRequestRef) =>
    show({ kind: "pullRequest", pullRequest })

  const highlights = useHighlights(thread.id)
  const highlighted = highlightCount(highlights)

  const openLead = () => show({ kind: "lead" })

  const toggleSidePanel = () => {
    if (reopensChanges) registry.refresh(changes)

    setPanel(togglePanel)
  }

  const pullRequests = useThreadPullRequests(thread.id)
  const pullRequest = currentPullRequest(pullRequests)
  const finishedState = useFinishedState()

  const sideChats = useAtomValue(sideChatsAtom(thread.id))

  useAtomSubscribe(sideChatsAtom(thread.id), () => registry.refresh(changes))

  const shownSideChat = pane?.kind === "sideChat" ? pane.threadId : null
  const setShownSideChat = useAtomSet(shownSideChatAtom(thread.id))

  useEffect(() => {
    setShownSideChat(shownSideChat)

    return () => setShownSideChat(null)
  }, [setShownSideChat, shownSideChat])

  const showSideChat = (threadId: string) => show({ kind: "sideChat", threadId })

  const openNewSideChat = async (quote?: Quote) => {
    const unused = sideChats.find(
      ({ thread: { id, sideChat } }) =>
        sideChat?.used === false &&
        panel.panes.some((open) => open.kind === "sideChat" && open.threadId === id),
    )

    const opened = unused?.thread ?? (await openSideChat(registry, thread.id))

    if (opened === null) return

    showSideChat(opened.id)

    if (quote !== undefined)
      await addToUnsent(registry, threadAtoms(opened.id), mentionLink({ kind: "quote", ...quote }))
  }

  const noSideChat = local
    ? ended.lastEnded === null && "Available once the Thread's first Turn ends."
    : "Not available for a Thread in a Sandbox."

  const paneChoices: ReadonlyArray<PaneChoice> = [
    ...(thread.lead === null
      ? []
      : [
          {
            id: "lead",
            ...paneLooks.lead,
            key: "l",
            open: openLead,
          },
        ]),
    ...(thread.checkout === null
      ? []
      : [
          {
            id: "changes",
            ...paneLooks.changes,
            key: "d",
            detail: <ThreadLineCounts changes={changes} />,
            open: () => show({ kind: "changes", wide: false }),
          },
        ]),
    ...(highlighted === 0
      ? []
      : [
          {
            id: "highlights",
            ...paneLooks.highlights,
            key: "h",
            detail: (
              <span className="ml-auto text-muted-foreground tabular-nums">{highlighted}</span>
            ),
            open: () => show({ kind: "highlights" }),
          },
        ]),
    {
      id: "browser",
      ...paneLooks.browser,
      key: "b",
      open: () => show({ kind: "browser" }),
    },
    ...(pullRequest === undefined
      ? []
      : [
          {
            id: "pull-request",
            label: "Pull request",
            icon: GitPullRequest,
            key: "p",
            open: () => openPullRequestPane(pullRequest.ref),
          },
        ]),
    {
      id: "side-chat",
      ...paneLooks.sideChat,
      key: "s",
      ...(noSideChat !== false && { unavailable: noSideChat }),
      open: () => void openNewSideChat(),
    },
  ]

  const availableChoices = paneChoices.filter(({ unavailable }) => unavailable === undefined)

  const detailsChoices = availableChoices.filter(({ id }) => id !== "pull-request")

  const [changesAction, actions] = Arr.partition(detailsChoices, (choice) =>
    choice.id === "changes"
      ? Result.succeed(detailsAction(choice))
      : Result.fail(detailsAction(choice)),
  )

  const earlierSideChats = sideChats
    .filter((listed) => listed.thread.sideChat?.used)
    .map((listed): PaneChoice => {
      const { id, name } = listed.thread

      return {
        id: `side-chat:${id}`,
        label: name,
        icon: MessagesSquare,
        detail: (
          <span className="shrink-0 text-xs text-muted-foreground">
            {waitsOnUser(listed) ? "Waiting on you" : "Side chat"}
          </span>
        ),
        open: () => showSideChat(id),
      }
    })

  const closeTab = (id: string) => {
    const closing = panel.panes.find((open) => paneId(open) === id)

    setPanel((current) => closePane(current, id))

    if (closing?.kind === "sideChat") void closeSideChat(registry, closing.threadId)
  }

  useActions([
    {
      id: "thread-side-panel",
      title: panel.open ? "Hide side panel" : "Show side panel",
      group: "Thread",
      icon: panel.open ? PanelRightClose : PanelRightOpen,
      shortcut: { key: "d", mod: true, allowInEditable: true },
      run: toggleSidePanel,
    },
    ...availableChoices.map(({ id, label, icon, open }): Action => ({
      id: `thread-pane-${id}`,
      title: `Open ${label}`,
      group: "Thread",
      icon,
      run: open,
    })),
  ])

  const chatHidden = pane?.kind === "changes" && pane.wide
  const split = !background && pane !== undefined && !chatHidden

  useLayoutEffect(() => {
    if (!split) return undefined

    const narrow = window.matchMedia("(width < 962px)")
    const fold = () => registry.set(threadsPanelOverlayAtom, narrow.matches ? false : null)
    fold()
    narrow.addEventListener("change", fold)

    return () => {
      narrow.removeEventListener("change", fold)
      registry.set(threadsPanelOverlayAtom, null)
    }
  }, [registry, split])

  const tabOf = (shown: Pane) =>
    Match.value(shown).pipe(
      Match.withReturnType<Omit<PaneTab, "id">>(),
      Match.discriminatorsExhaustive("kind")({
        picker: () => ({
          label: "New tab",
          content: <PanePicker choices={[...paneChoices, ...earlierSideChats]} />,
        }),
        lead: () => ({
          ...paneLooks.lead,
          content: isLead(thread) && <LeadPane lead={thread} />,
        }),
        changes: (tab) => ({
          ...paneLooks.changes,
          content: (
            <ChangesPane
              thread={thread}
              changes={changes}
              wide={tab.wide}
              onWideChange={(wide) =>
                setPanel((current) => openPane(current, { kind: "changes", wide }))
              }
            />
          ),
        }),
        highlights: () => ({
          ...paneLooks.highlights,
          content: <HighlightsPane highlights={highlights} openFile={openTarget} />,
        }),
        file: (tab) => ({
          label: fileName(tab.path),
          hint: tab.path,
          icon: fileIcon(tab.path),
          content: (
            <FilePane
              threadId={thread.id}
              path={tab.path}
              local={local}
              lastEnded={ended.lastEnded}
            />
          ),
        }),
        browser: () => ({
          ...paneLooks.browser,
          content: (
            <BrowserPane
              threadId={thread.id}
              sandbox={Predicate.isTagged(thread.place, "sandbox")}
              lastEnded={ended.lastEnded}
            />
          ),
        }),
        pullRequest: (tab) => {
          const finished = finishedState(tab.pullRequest)
          const reference = referenceText(tab.pullRequest)

          return {
            label: `#${tab.pullRequest.number}`,
            ...(finished === undefined
              ? { hint: reference, icon: GitPullRequest }
              : {
                  hint: `${reference}, ${finished.label.toLowerCase()}`,
                  icon: finished.icon,
                  tone: finished.tone,
                }),
            content: (
              <PullRequestPane
                pullRequest={tab.pullRequest}
                canWrite={!isGone(thread.sandbox?.reach)}
              />
            ),
          }
        },
        sideChat: (tab) => {
          const sideChat = sideChats.find((listed) => listed.thread.id === tab.threadId)?.thread

          return {
            ...paneLooks.sideChat,
            ...(sideChat !== undefined && { label: sideChat.name }),
            content:
              sideChat === undefined ? (
                <p className="p-6 text-sm text-muted-foreground">This side chat is gone.</p>
              ) : (
                <SideChatPane sideChat={sideChat} openFile={openTarget} />
              ),
          }
        },
      }),
    )

  return (
    <ThreadAtomsContext value={atoms}>
      <MarkTurnSeen threadId={thread.id} hidden={chatHidden} />
      <PullRequestPanes value={openPullRequestPane}>
        {!background && pullRequest !== undefined && (
          <PreloadPullRequest key={referenceKey(pullRequest.ref)} pullRequest={pullRequest.ref} />
        )}
        <ThreadFrame
          label={thread.name}
          heading={
            isLead(thread) ? (
              <LeadTitle thread={thread} />
            ) : (
              <>
                <h1 className="truncate font-medium">
                  <ThreadName name={thread.name} />
                </h1>
                {startedBy !== undefined && <StartedByLink starter={startedBy} />}
              </>
            )
          }
          sidePanel={{
            open: panel.open,
            onToggle: toggleSidePanel,
            element: panelElement,
            chatHidden,
          }}
          details={{
            isLead: isLead(thread),
            place: thread.place,
            checkout: thread.checkout,
            usersFolder: thread.usersFolder,
            branch: thread.branch ?? undefined,
            pullRequests,
            subagents: <ThreadSubagents threadId={thread.id} />,
            subscriptions: <ThreadSubscriptions threadId={thread.id} pullRequests={pullRequests} />,
            changesAction,
            actions,
          }}
        >
          <TranscriptProblem />
          <FileLinks value={fileLinks}>
            <BrowserLinks value={browserLinks}>
              <SidePanelLayout label="Pane layout" mainHidden={chatHidden}>
                <SidePanelMain>
                  <ChatBesideDetails>
                    <ThreadChat
                      thread={thread}
                      onAskInSideChat={
                        noSideChat === false ? (quote) => void openNewSideChat(quote) : undefined
                      }
                      notices={
                        <WaitingSideChats
                          threadId={thread.id}
                          shown={shownSideChat}
                          onOpen={showSideChat}
                        />
                      }
                    />
                  </ChatBesideDetails>
                </SidePanelMain>
                {pane !== undefined && (
                  <TabbedSidePanel
                    tabs={panel.panes.map((tab) => ({ id: paneId(tab), ...tabOf(tab) }))}
                    ref={setPanelElement}
                    selected={paneId(pane)}
                    width={thread.lead === null ? threadPaneWidthAtom : leadPaneWidthAtom}
                    onSelect={(id) => setPanel((current) => selectPane(current, id))}
                    onClose={closeTab}
                    onNewTab={() => show({ kind: "picker" })}
                  />
                )}
              </SidePanelLayout>
            </BrowserLinks>
          </FileLinks>
        </ThreadFrame>
      </PullRequestPanes>
    </ThreadAtomsContext>
  )
})
