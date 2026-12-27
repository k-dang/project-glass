import { RegistryContext, useAtomSet, useAtomSubscribe, useAtomValue } from "@effect/atom-react"
import {
  type BackgroundTask,
  type Thread,
  type Transcript as TranscriptModel,
  emptyTranscript,
  asksPermission,
  goneExplanation,
  isGone,
  isNothingUnsent,
  isWaiting,
  type PullRequestRef,
  type QueuedMessage,
  referenceKey,
  referenceText,
  type RequestPart,
  type SentMessage,
  sentOf,
  type Turn,
} from "@glass/contracts"
import { cn } from "cn"
import { Exit, Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  FileDiff,
  GitPullRequest,
  Globe,
  LayoutList,
  MessagesSquare,
  Pin,
  PanelRightClose,
  PanelRightOpen,
  Plus,
} from "lucide-react"
import { memo, type MouseEvent, type ReactNode, use, useContext, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { useMountWatch } from "./rendererEvents"
import { AgentStatuses } from "./AgentStatuses"
import { Transcript } from "./Transcript"
import { BackgroundToolCalls, emptyBackgroundCalls } from "./toolCalls"
import { threadColumn } from "./threadColumn"
import { ChangesPane, ThreadLineCounts } from "./ThreadChanges"
import { ChatBesideDetails, ThreadDetailsAction, ThreadFrame } from "./ThreadFrame"
import { useOpenTarget } from "./HighlightCards"
import { highlightCount, HighlightsPane, useHighlights } from "./HighlightsPane"
import { ThreadReportChip } from "./Report"
import { ThreadName } from "./ThreadName"
import { LeadPane } from "./LeadPane"
import { isLead, type LeadThread, LeadTitle, StartedByLead, useOpenIssue } from "./Leads"
import { IssueLinks } from "./glassLinks"
import { LeadDock } from "./LeadDock"
import { LeadIntro } from "./LeadIntro"
import { currentPullRequest, PullRequestPanes, useThreadPullRequests } from "./ThreadPullRequest"
import { requestNames } from "./standing"
import { leadPaneWidthAtom, SidePanelLayout, SidePanelMain, threadPaneWidthAtom } from "./SidePanel"
import {
  closePane,
  openPane,
  type Pane,
  paneId,
  requestedPaneAtom,
  selectPane,
  shownPane,
  type SidePanelState,
  togglePanel,
} from "./sidePanelState"
import { type PaneTab, TabbedSidePanel } from "./TabbedSidePanel"
import { fileName } from "./fileName"
import { ThreadSubscriptions } from "./ThreadSubscriptions"
import { PullRequestPane } from "./PullRequestPane"
import { type PaneChoice, PanePicker } from "./PanePicker"
import { PreloadPullRequest } from "./preloadPullRequest"
import {
  pendingChanges,
  threadChangesAtom,
  ThreadChangesKey,
  threadsAtom,
  changeModelAtom,
  changePermissionModeAtom,
  placeKey,
  reachSandboxAtom,
  type TranscriptResult,
} from "./threadsArea"
import { backendReachableAtom } from "./backend"
import { outbox, pendingReply, replyProblem, refusedReplies } from "./outbox"
import { usePersistedComposer } from "./composer"
import {
  threadAtoms,
  ThreadAtomsContext,
  useActiveTranscriptAtom,
  useThreadCommands,
  useThreadAtoms,
} from "./thread"
import { type ComposerSuggestion, MessageBox } from "./MessageBox"
import { SideChatIntro, SideChatPane, WaitingSideChats } from "./SideChatPane"
import { closeSideChat, openSideChat, sideChatsAtom, waitingSideChatsAtom } from "./sideChats"
import { ModelPicker } from "./ModelPicker"
import { PermissionModePicker } from "./PermissionModePicker"
import { ProblemAlert } from "./ProblemAlert"
import { QueuedMessages } from "./QueuedMessages"
import { type Problem, problemText, settledProblem, streamProblem } from "./problems"
import { rememberPlace } from "./savedPlace"
import { type Action, useActions } from "./actions"
import { useComposerFeedback } from "./useComposerFeedback"
import { BrowserLinks, BrowserPane } from "./BrowserPane"
import { endedTurnsStateAtom, fileIcon, FileLinks, FilePane, useFileLinks } from "./ThreadFiles"
import { type FeedbackNotesStore, useFeedbackNotes } from "./useFeedbackNotes"
import { markTurnSeenAtom } from "./needsYou"
import { useWindowFocused } from "./useWindowFocused"
import { InBackground, KeptView } from "./inBackground"
import { TranscriptThread } from "./artifactView"

const paneLooks = {
  lead: { label: "Lead", icon: LayoutList },
  changes: { label: "Changes", icon: FileDiff },
  highlights: { label: "Highlights", icon: Pin },
  browser: { label: "Browser", icon: Globe },
  sideChat: { label: "Side chat", icon: MessagesSquare },
}

const KEPT_THREADS = 8

const lastSent = (
  turns: ReadonlyArray<Turn>,
  queued: ReadonlyArray<QueuedMessage>,
): SentMessage | null => {
  const turn = turns.at(-1)
  const steers = turn?.parts.flatMap((part) => (Predicate.isTagged(part, "Steer") ? [part] : []))
  const last = queued.at(-1) ?? steers?.at(-1) ?? turn

  return last === undefined || isNothingUnsent(last) ? null : sentOf(last)
}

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

export function ThreadViews(props: { threadId: string | null }) {
  const threads = useAtomValue(threadsAtom)
  const listed = Option.getOrElse(AsyncResult.value(threads), () => [])
  const threadId = listed.find(({ id }) => id === props.threadId)?.sideChat?.of ?? props.threadId
  const listedShown = threadId !== null && listed.some(({ id }) => id === threadId)
  const byRecency = useKeptThreads(listedShown ? threadId : null, listed)
  const renderOrder = byRecency.toSorted()
  const registry = useContext(RegistryContext)

  useMountWatch("ThreadViews", null)

  useEffect(() => {
    if (listedShown) rememberPlace(registry, { area: "threads", threadId })
  }, [registry, listedShown, threadId])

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
                <OpenThread
                  thread={thread}
                  startedBy={starter !== undefined && isLead(starter) ? starter : undefined}
                />
              </KeptView>,
            ]
      })}
    </>
  )
}

const sameStringSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && Array.from(a).every((id) => b.has(id))

const backgroundToolCallsAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): ReadonlySet<string> => {
    const tasks = Option.getOrElse(AsyncResult.value(result), () => emptyTranscript).backgroundTasks

    if (tasks.length === 0) return emptyBackgroundCalls

    const ids = tasks.flatMap(({ toolCallId }) => toolCallId ?? [])

    return ids.length === 0 ? emptyBackgroundCalls : new Set(ids)
  }).pipe(Atom.withEquality(sameStringSet)),
)

const transcriptFailureAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result) =>
    AsyncResult.isFailure(result) && !result.waiting ? result.cause : null,
  ),
)

const lastTurnEndedAtAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(
    transcript,
    (result) =>
      Option.getOrElse(AsyncResult.value(result), () => emptyTranscript).turns.at(-1)?.ended?.at,
  ),
)

interface TranscriptViewState {
  readonly turns: ReadonlyArray<Turn>
  readonly earlierTurns: number
  readonly status: string | null
  readonly setup: TranscriptModel["setup"]
  readonly atStart: boolean
}

const sameTranscriptView = (a: TranscriptViewState, b: TranscriptViewState) =>
  a.turns === b.turns &&
  a.earlierTurns === b.earlierTurns &&
  a.status === b.status &&
  a.setup === b.setup &&
  a.atStart === b.atStart

const transcriptViewAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): TranscriptViewState => {
    const loaded = AsyncResult.value(result)
    const { turns, earlierTurns, status, setup } = Option.getOrElse(loaded, () => emptyTranscript)

    return {
      turns,
      earlierTurns,
      status,
      setup,
      atStart: Option.exists(loaded, (current) => current.earlierTurns === 0),
    }
  }).pipe(Atom.withEquality(sameTranscriptView)),
)

interface AgentStatusesState {
  readonly agentStatuses: TranscriptModel["agentStatuses"]
  readonly backgroundTasks: ReadonlyArray<BackgroundTask>
}

const sameAgentStatusesState = (a: AgentStatusesState, b: AgentStatusesState) =>
  a.agentStatuses === b.agentStatuses && a.backgroundTasks === b.backgroundTasks

const agentStatusesStateAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): AgentStatusesState => {
    const { agentStatuses, backgroundTasks } = Option.getOrElse(
      AsyncResult.value(result),
      () => emptyTranscript,
    )

    return { agentStatuses, backgroundTasks }
  }).pipe(Atom.withEquality(sameAgentStatusesState)),
)

interface ComposerState {
  readonly running: boolean
  readonly waiting: RequestPart | undefined
  readonly queued: ReadonlyArray<QueuedMessage>
  readonly recall: SentMessage | null
  readonly empty: boolean
}

const sameSentMessage = (a: SentMessage | null, b: SentMessage | null) =>
  a === b || (a !== null && b !== null && a.message === b.message && a.images === b.images)

const sameComposerState = (a: ComposerState, b: ComposerState) =>
  a.running === b.running &&
  a.waiting === b.waiting &&
  a.queued === b.queued &&
  a.empty === b.empty &&
  sameSentMessage(a.recall, b.recall)

const composerStateAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): ComposerState => {
    const { turns, queued } = Option.getOrElse(AsyncResult.value(result), () => emptyTranscript)
    const last = turns.at(-1)

    return {
      running: last?.ended === null,
      waiting: last?.parts.find(isWaiting),
      queued,
      recall: lastSent(turns, queued),
      empty: turns.length === 0,
    }
  }).pipe(Atom.withEquality(sameComposerState)),
)

export function MarkTurnSeen(props: { threadId: string; hidden: boolean }) {
  const atoms = useThreadAtoms()
  const background = use(InBackground)
  const transcript = useActiveTranscriptAtom(atoms)
  const markTurnSeen = useAtomSet(markTurnSeenAtom)
  const focused = useWindowFocused()
  const endedAt = useAtomValue(lastTurnEndedAtAtom(transcript))

  useEffect(() => {
    if (!background && focused && !props.hidden && endedAt !== undefined)
      markTurnSeen({ threadId: props.threadId, endedAt })
  }, [markTurnSeen, background, focused, props.hidden, endedAt, props.threadId])

  return null
}

const OpenThread = memo(function OpenThread(props: {
  thread: Thread
  startedBy: LeadThread | undefined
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
      setPanel((current) => openPane(current, requested))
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
  const openIssue = useOpenIssue(thread.id, openLead)

  const toggleSidePanel = () => {
    if (reopensChanges) registry.refresh(changes)

    setPanel(togglePanel)
  }

  const pullRequests = useThreadPullRequests(thread.id)
  const pullRequest = currentPullRequest(pullRequests)

  const sideChats = useAtomValue(sideChatsAtom(thread.id))
  const waitingSideChats = useAtomValue(waitingSideChatsAtom(thread.id))

  const showSideChat = (threadId: string) => show({ kind: "sideChat", threadId })

  const openNewSideChat = async () => {
    const opened = await openSideChat(registry, thread.id)

    if (opened !== null) showSideChat(opened.id)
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

  const earlierSideChats = sideChats
    .filter(({ sideChat }) => sideChat?.used)
    .map(({ id, name }): PaneChoice => ({
      id: `side-chat:${id}`,
      label: name,
      icon: MessagesSquare,
      detail: (
        <span className="shrink-0 text-xs text-muted-foreground">
          {waitingSideChats.some((waiting) => waiting.id === id) ? "Waiting on you" : "Side chat"}
        </span>
      ),
      open: () => showSideChat(id),
    }))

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

  const tabOf = (shown: Pane) =>
    Match.value(shown).pipe(
      Match.withReturnType<Omit<PaneTab, "id">>(),
      Match.discriminatorsExhaustive("kind")({
        picker: () => ({
          label: "New tab",
          icon: Plus,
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
        pullRequest: (tab) => ({
          label: `#${tab.pullRequest.number}`,
          hint: referenceText(tab.pullRequest),
          icon: GitPullRequest,
          content: <PullRequestPane pullRequest={tab.pullRequest} />,
        }),
        sideChat: (tab) => {
          const sideChat = sideChats.find(({ id }) => id === tab.threadId)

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
                {startedBy !== undefined && <StartedByLead lead={startedBy} issue={thread.issue} />}
              </>
            )
          }
          report={<ThreadReportChip threadId={thread.id} />}
          sidePanel={{
            open: panel.open,
            onToggle: toggleSidePanel,
            beside: chatHidden ? null : panelElement,
          }}
          details={{
            place: thread.place,
            checkout: thread.checkout,
            usersFolder: thread.usersFolder,
            branch: thread.branch ?? undefined,
            pullRequests,
            subscriptions: <ThreadSubscriptions threadId={thread.id} pullRequests={pullRequests} />,
            localSkills: thread.localSkills,
            actions: availableChoices.map(({ id, label, icon: Icon, detail, open }) => (
              <ThreadDetailsAction key={id} onNavigate={open}>
                <Icon aria-hidden className="text-muted-foreground" />
                <span className="truncate">{label}</span>
                {detail}
              </ThreadDetailsAction>
            )),
          }}
        >
          <TranscriptProblem />
          <FileLinks value={fileLinks}>
            <BrowserLinks value={browserLinks}>
              <IssueLinks value={isLead(thread) ? openIssue : null}>
                <SidePanelLayout label="Pane layout" mainHidden={chatHidden}>
                  <SidePanelMain>
                    <ChatBesideDetails>
                      <ThreadChat
                        thread={thread}
                        notices={
                          <WaitingSideChats
                            threadId={thread.id}
                            shown={pane?.kind === "sideChat" ? pane.threadId : null}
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
              </IssueLinks>
            </BrowserLinks>
          </FileLinks>
        </ThreadFrame>
      </PullRequestPanes>
    </ThreadAtomsContext>
  )
})

export function TranscriptProblem() {
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const cause = useAtomValue(transcriptFailureAtom(activeTranscript))
  const registry = use(RegistryContext)

  return (
    cause !== null && (
      <div className="px-6 pt-4">
        <ProblemAlert
          problem={streamProblem(cause)}
          action={{ label: "Reconnect", run: () => registry.refresh(atoms.transcript) }}
        />
      </div>
    )
  )
}

function ThreadTranscript(props: { thread: Thread; inArtifactView: boolean }) {
  const { thread } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const loadEarlier = useAtomSet(atoms.loadEarlier)

  const { turns, earlierTurns, status, setup, atStart } = useAtomValue(
    transcriptViewAtom(activeTranscript),
  )

  const lead = isLead(thread) ? thread : null

  return (
    <Transcript
      turns={turns}
      earlierTurns={earlierTurns}
      onShowEarlier={loadEarlier}
      status={status}
      setup={setup}
      above={
        atStart &&
        ((lead !== null && <LeadIntro lead={lead} />) ||
          (thread.sideChat !== null && <SideChatIntro />))
      }
      lead={lead}
      narrow={props.inArtifactView}
    />
  )
}

function ThreadAgentStatuses(props: { threadId: string }) {
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const { agentStatuses, backgroundTasks } = useAtomValue(agentStatusesStateAtom(activeTranscript))

  return (
    <AgentStatuses threadId={props.threadId} statuses={agentStatuses} tasks={backgroundTasks} />
  )
}

function measureComposer(element: HTMLDivElement | null) {
  const chat = element?.parentElement

  if (!element || !chat) return undefined

  const update = () =>
    chat.style.setProperty("--composer-inset", `calc(${element.offsetHeight}px + 1rem)`)

  update()
  const observer = new ResizeObserver(update)
  observer.observe(element)

  return () => {
    observer.disconnect()
    chat.style.removeProperty("--composer-inset")
  }
}

export function ThreadChat(props: {
  thread: Thread
  inArtifactView?: boolean
  notices?: ReactNode
}) {
  const { thread, inArtifactView = false } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const backgroundCalls = backgroundToolCallsAtom(activeTranscript)
  const reach = thread.sandbox?.reach
  const readOnly = isGone(reach) ? goneExplanation(reach) : null

  const dock = isLead(thread) && <LeadDock key={thread.id} leadId={thread.id} />

  return (
    <div data-thread-chat className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <BackgroundToolCalls value={backgroundCalls}>
        <TranscriptThread value={thread}>
          <ThreadTranscript thread={thread} inArtifactView={inArtifactView} />
        </TranscriptThread>
      </BackgroundToolCalls>
      <div
        ref={measureComposer}
        className="clear-of-details absolute right-[calc(1.5rem+var(--details-room))] bottom-4 left-6 z-10 mx-auto max-h-[80%] max-w-3xl overflow-y-auto rounded-lg bg-background/95 shadow-sm backdrop-blur-md *:data-[slot=message-box]:px-0 *:data-[slot=message-box]:pb-0 *:data-[slot=message-box]:first:pt-0"
      >
        <ThreadAgentStatuses threadId={thread.id} />
        {props.notices}
        {reach === "unreachable" && <UnreachableNotice threadId={thread.id} />}
        {readOnly !== null ? (
          <>
            {dock && <div className="pt-2">{dock}</div>}
            <output
              className={cn(threadColumn, "block w-full px-6 py-4 text-sm text-muted-foreground")}
            >
              {readOnly}
            </output>
          </>
        ) : (
          <Composer thread={thread} dock={dock} beam={!inArtifactView} />
        )}
      </div>
    </div>
  )
}

const composerPlaceholder = (
  running: boolean,
  waiting: RequestPart | undefined,
  idle = "Message the Thread",
) => {
  if (waiting !== undefined) return `Answer the ${requestNames[waiting._tag]} above first`

  return running ? "Queue a message, or Steer the agent with ⌘Enter" : idle
}

function WaitingNotice(props: { waiting: RequestPart }) {
  const { waiting } = props

  const show = (event: MouseEvent<HTMLElement>) =>
    Array.from(
      event.currentTarget
        .closest("[data-thread-chat]")
        ?.querySelectorAll<HTMLElement>("[data-request-id]") ?? [],
    )
      .find((card) => card.dataset.requestId === waiting.requestId && card.checkVisibility())
      ?.scrollIntoView({ behavior: "smooth", block: "center" })

  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      The agent waits on your answer to its {requestNames[waiting._tag]}.
      <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={show}>
        Show it
      </Button>
    </p>
  )
}

function UnreachableNotice({ threadId }: { threadId: string }) {
  const tried = useAtomValue(reachSandboxAtom(threadId))
  const tryAgain = useAtomSet(reachSandboxAtom(threadId))
  const problem = settledProblem(tried)

  return (
    <output className={cn(threadColumn, "block w-full px-6 pt-2 text-sm text-muted-foreground")}>
      Glass can't reach this Thread's Sandbox. Once it answers, Glass fills in what its agent did.{" "}
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0"
        disabled={tried.waiting}
        onClick={() => tryAgain()}
      >
        Try again
      </Button>
      {problem !== null && <span className="block">{problemText(problem)}</span>}
    </output>
  )
}

function Composer(props: { thread: Thread; dock: ReactNode; beam: boolean }) {
  const { thread } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const state = useAtomValue(composerStateAtom(activeTranscript))
  const changed = useAtomValue(changeModelAtom(thread.id))
  const changeModel = useAtomSet(changeModelAtom(thread.id))
  const modeChanged = useAtomValue(changePermissionModeAtom(thread.id))
  const changePermissionMode = useAtomSet(changePermissionModeAtom(thread.id))
  const feedback = useFeedbackNotes(thread.id)

  const placeholder = isLead(thread)
    ? `Message ${thread.name}`
    : thread.sideChat === null
      ? "Message the Thread"
      : "Ask in this side chat"

  useMountWatch("Composer", thread.id)

  return (
    <ThreadComposerView
      running={state.running}
      waiting={state.waiting}
      queued={state.queued}
      recall={state.recall}
      feedback={feedback}
      dock={props.dock}
      label={thread.sideChat === null ? "Message" : "Message the side chat"}
      focusOnOpen={thread.sideChat !== null}
      idlePlaceholder={
        isLead(thread) && state.empty ? `What should ${thread.name} look after?` : placeholder
      }
      beam={props.beam}
      problem={settledProblem(changed) ?? settledProblem(modeChanged)}
      pickers={
        <>
          <ModelPicker
            harness={thread.harness}
            placeKey={placeKey(thread.place)}
            model={thread.model}
            effort={thread.effort}
            onChange={changeModel}
          />
          {asksPermission(thread.place) && thread.permissionMode !== null && (
            <PermissionModePicker
              harness={thread.harness}
              permissionMode={thread.permissionMode}
              onChange={changePermissionMode}
            />
          )}
        </>
      }
    />
  )
}

export function ThreadComposer(props: {
  turns: ReadonlyArray<Turn>
  queued: ReadonlyArray<QueuedMessage>
  label?: string
  idlePlaceholder?: string
  textOnly?: boolean
  problem?: Problem | null
  pickers?: ReactNode
  suggestions?: ReadonlyArray<ComposerSuggestion>
  feedback?: FeedbackNotesStore
  beam?: boolean
}) {
  const { turns, queued, ...rest } = props
  const last = turns.at(-1)

  return (
    <ThreadComposerView
      {...rest}
      running={last?.ended === null}
      waiting={last?.parts.find(isWaiting)}
      queued={queued}
      recall={lastSent(turns, queued)}
    />
  )
}

function ThreadComposerView(props: {
  running: boolean
  waiting: RequestPart | undefined
  queued: ReadonlyArray<QueuedMessage>
  recall: SentMessage | null
  dock?: ReactNode
  focusOnOpen?: boolean
  label?: string
  idlePlaceholder?: string
  textOnly?: boolean
  problem?: Problem | null
  pickers?: ReactNode
  suggestions?: ReadonlyArray<ComposerSuggestion>
  feedback?: FeedbackNotesStore
  beam?: boolean
}) {
  const { running, waiting } = props
  const atoms = useThreadAtoms()
  const [composed, setComposed] = usePersistedComposer(atoms)
  const commands = useThreadCommands(atoms.commands, composed.message)
  const registry = useContext(RegistryContext)
  const online = useAtomValue(backendReachableAtom)
  const pending = useAtomValue(pendingReply(atoms.composerKey))
  const recoverable = useAtomValue(refusedReplies(atoms.composerKey))
  const refused = useAtomValue(replyProblem(atoms.composerKey))
  const sent = useAtomValue(atoms.send)
  const send = useAtomSet(atoms.send, { mode: "promiseExit" })
  const steered = useAtomValue(atoms.steer)
  const steer = useAtomSet(atoms.steer, { mode: "promiseExit" })
  const stopped = useAtomValue(atoms.stop)
  const stop = useAtomSet(atoms.stop)
  const canceled = useAtomValue(atoms.cancelQueued)
  const sentNow = useAtomValue(atoms.sendQueued)

  const { editing, ...feedback } = useComposerFeedback(
    props.feedback,
    async (message) => Exit.isSuccess(await send(message)),
    async (message) => Exit.isSuccess(await steer(message)),
  )

  return (
    <>
      {recoverable.map((reply) => (
        <div key={reply.input.messageId} className="flex items-center gap-2 px-6 text-sm">
          <span className="truncate">{reply.input.message || "Feedback notes"}</span>
          <Button
            variant="link"
            size="sm"
            disabled={!isNothingUnsent(composed)}
            onClick={() => {
              void registry.get(outbox).restore(reply)
            }}
          >
            Restore message
          </Button>
        </div>
      ))}
      {pending !== null && (
        <div className="flex items-center gap-2 px-6 text-sm">
          <output className="shrink-0">{online ? "Sending…" : "Waiting for connection"}</output>
          <span className="truncate">{pending.input.message || "Feedback notes"}</span>
        </div>
      )}
      {props.queued.length > 0 && (
        <div className="px-6">
          <QueuedMessages queued={props.queued} running={running} />
        </div>
      )}
      <MessageBox
        composed={composed}
        setComposed={setComposed}
        label={props.label ?? "Message"}
        textOnly={props.textOnly ?? false}
        placeholder={composerPlaceholder(running, waiting, props.idlePlaceholder)}
        holdUntilAccepted={atoms.durableSend || feedback.holdUntilAccepted === true}
        blocked={
          pending !== null || sent.waiting || steered.waiting || waiting !== undefined || editing
        }
        problem={
          settledProblem(sent) ??
          refused ??
          settledProblem(steered) ??
          settledProblem(stopped) ??
          settledProblem(canceled) ??
          settledProblem(sentNow) ??
          props.problem ??
          null
        }
        {...feedback}
        dock={props.dock}
        focusOnOpen={props.focusOnOpen ?? false}
        recall={props.recall}
        onStop={running ? () => stop() : null}
        beam={props.beam ?? false}
        notice={waiting !== undefined && <WaitingNotice waiting={waiting} />}
        commands={commands}
        fileSource={atoms.fileSource}
        pickers={props.pickers}
        suggestions={props.suggestions ?? []}
      />
    </>
  )
}
