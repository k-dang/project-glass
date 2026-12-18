import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type BackgroundTask,
  type Thread,
  type Transcript as TranscriptModel,
  emptyTranscript,
  asksPermission,
  harnessDefinitions,
  goneExplanation,
  isGone,
  isNothingUnsent,
  isWaiting,
  type PullRequestRef,
  type QueuedMessage,
  referenceKey,
  repositoryKey,
  type RequestPart,
  type SentMessage,
  sentOf,
  type Turn,
} from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  ArrowLeft,
  ArrowUp,
  Square,
  FileDiff,
  GitPullRequest,
  Globe,
  LayoutList,
  PanelRightClose,
  PanelRightOpen,
  X,
} from "lucide-react"
import { memo, type ReactNode, use, useContext, useEffect, useRef, useState } from "react"
import { Button, buttonVariants } from "@/components/ui/button"
import { useMountWatch } from "./rendererEvents"
import { AgentStatuses } from "./AgentStatuses"
import { Transcript } from "./Transcript"
import { BackgroundToolCalls, emptyBackgroundCalls } from "./toolCalls"
import { sentFrom } from "./UserMessage"
import { threadColumn } from "./threadColumn"
import { ChangesPane, ThreadLineCounts } from "./ThreadChanges"
import { ThreadDetailsAction, ThreadDetailsIsland, ThreadFrame } from "./ThreadFrame"
import { ThreadReportChip } from "./Report"
import { ThreadName } from "./ThreadName"
import { isLead, LeadPane, type LeadThread, LeadTitle, StartedByLead, useOpenIssue } from "./Leads"
import { IssueLinks } from "./glassLinks"
import { LeadDock } from "./LeadDock"
import { LeadIntro } from "./LeadIntro"
import { PullRequestPanes, useThreadPullRequest } from "./ThreadPullRequest"
import { SidePanelLayout, SidePanelMain } from "./SidePanel"
import { ThreadSubscriptions } from "./ThreadSubscriptions"
import { PullRequestPane } from "./PullRequestPane"
import { type PaneChoice, PanePicker } from "./PanePicker"
import { PreloadPullRequest } from "./preloadPullRequest"
import {
  QueueItem,
  QueueItemAction,
  QueueItemActions,
  QueueItemAttachment,
  QueueItemContent,
  QueueItemRow,
  QueueList,
} from "@/components/ui/queue"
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
import { usePersistedComposer } from "./composer"
import {
  threadAtoms,
  ThreadAtomsContext,
  useActiveTranscriptAtom,
  useThreadCommands,
  useThreadAtoms,
} from "./thread"
import { MessageText, readableText } from "./Mentions"
import { createImageViewer, ImageViewer } from "./ImageViewer"
import { Attachment, type ComposerSuggestion, MessageBox } from "./MessageBox"
import { SentFeedback } from "./FeedbackNotes"
import { ModelPicker } from "./ModelPicker"
import { PermissionModePicker } from "./PermissionModePicker"
import { ProblemAlert } from "./ProblemAlert"
import { type Problem, problemText, settledProblem, streamProblem } from "./problems"
import { rememberPlace } from "./savedPlace"
import { type Action, useActions } from "./actions"
import { useComposerFeedback } from "./useComposerFeedback"
import { BrowserLinks, BrowserPane, type BrowserPaneHandle } from "./BrowserPane"
import { threadFileAddress } from "./browserAddress"
import { endedTurnsStateAtom, FileLinks, FilePane, isHtmlFile, useFileLinks } from "./ThreadFiles"
import { type FeedbackNotesStore, useFeedbackNotes } from "./useFeedbackNotes"
import { markTurnSeenAtom } from "./inboxArea"
import { useWindowFocused } from "./useWindowFocused"
import { InBackground, KeptView } from "./inBackground"

type SidePane =
  | { kind: "picker" }
  | { kind: "changes"; wide: boolean }
  | { kind: "file"; path: string }
  | { kind: "browser"; address: string | null }
  | { kind: "pullRequest"; pullRequest: PullRequestRef }
  | { kind: "overview" }
  | null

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
  const { threadId } = props
  const threads = useAtomValue(threadsAtom)
  const listed = Option.getOrElse(AsyncResult.value(threads), () => [])
  const shown = listed.find(({ id }) => id === threadId)
  const listedShown = shown !== undefined
  const byRecency = useKeptThreads(listedShown ? threadId : null, listed)
  const renderOrder = byRecency.toSorted()
  const registry = useContext(RegistryContext)

  useMountWatch("ThreadViews", null)

  useEffect(() => {
    if (shown)
      rememberPlace(
        registry,
        shown.swarmId === null
          ? { area: "threads", threadId: shown.id }
          : { area: "threads", swarmId: shown.swarmId },
      )
  }, [registry, shown])

  return (
    <ThreadDetailsIsland>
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
    </ThreadDetailsIsland>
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
  readonly atStart: boolean
}

const sameTranscriptView = (a: TranscriptViewState, b: TranscriptViewState) =>
  a.turns === b.turns &&
  a.earlierTurns === b.earlierTurns &&
  a.status === b.status &&
  a.atStart === b.atStart

const transcriptViewAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): TranscriptViewState => {
    const loaded = AsyncResult.value(result)
    const { turns, earlierTurns, status } = Option.getOrElse(loaded, () => emptyTranscript)

    return {
      turns,
      earlierTurns,
      status,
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

const waitingInInboxAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(
    transcript,
    (result) =>
      Option.getOrElse(AsyncResult.value(result), () => emptyTranscript)
        .turns.at(-1)
        ?.parts.some(isWaiting) === true,
  ),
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

function MarkTurnSeen(props: { threadId: string; hidden: boolean }) {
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

  const [pane, setPane] = useState<SidePane>(thread.lead === null ? null : { kind: "overview" })

  if (background && pane?.kind === "browser") setPane(null)

  const closePane = () => setPane(null)

  const browserPane = useRef<BrowserPaneHandle>(null)

  const showBrowser = () =>
    setPane((current) =>
      current?.kind === "browser" ? current : { kind: "browser", address: null },
    )

  const openBrowser = (address: string) => {
    if (browserPane.current === null) setPane({ kind: "browser", address })
    else browserPane.current.open(address)
  }

  const openFile = (path: string) =>
    isHtmlFile(path)
      ? openBrowser(threadFileAddress(thread.id, path))
      : setPane({ kind: "file", path })

  const browserLinks = { open: openBrowser }
  const fileLinks = useFileLinks(thread.id, ended.endedTurns, ended.loaded, openFile)

  const openPullRequestPane = (pullRequest: PullRequestRef) =>
    setPane({ kind: "pullRequest", pullRequest })

  const registry = use(RegistryContext)

  const changes = ended.initial
    ? pendingChanges
    : threadChangesAtom(new ThreadChangesKey({ threadId: thread.id, lastEnded: ended.lastEnded }))

  const openOverview = () => setPane({ kind: "overview" })
  const openIssue = useOpenIssue(thread.id, openOverview)

  const openChanges = () => {
    registry.refresh(changes)
    setPane({ kind: "changes", wide: false })
  }

  const pullRequest = useThreadPullRequest(thread.id)

  const paneChoices: ReadonlyArray<PaneChoice> = [
    ...(thread.lead === null
      ? []
      : [
          {
            id: "overview",
            label: "Overview",
            icon: LayoutList,
            key: "o",
            open: () => setPane({ kind: "overview" }),
          },
        ]),
    {
      id: "changes",
      label: "Changes",
      icon: FileDiff,
      key: "d",
      detail: <ThreadLineCounts changes={changes} />,
      open: openChanges,
    },
    { id: "browser", label: "Browser", icon: Globe, key: "b", open: showBrowser },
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
  ]

  useActions(
    thread.swarmId === null
      ? [
          {
            id: "thread-pane",
            title: pane === null ? "Open a pane" : "Close the pane",
            group: "Thread",
            icon: pane === null ? PanelRightOpen : PanelRightClose,
            shortcut: { key: "d", mod: true, allowInEditable: true },
            run: () => setPane((current) => (current === null ? { kind: "picker" } : null)),
          },
          ...paneChoices.map(({ id, label, icon, open }): Action => ({
            id: `thread-pane-${id}`,
            title: `Open ${label}`,
            group: "Thread",
            icon,
            run: open,
          })),
        ]
      : [],
  )

  const chatHidden = pane?.kind === "changes" && pane.wide

  return (
    <ThreadAtomsContext value={atoms}>
      <MarkTurnSeen threadId={thread.id} hidden={chatHidden} />
      <PullRequestPanes value={openPullRequestPane}>
        {!background && thread.swarmId === null && pullRequest !== undefined && (
          <PreloadPullRequest key={referenceKey(pullRequest.ref)} pullRequest={pullRequest.ref} />
        )}
        <ThreadFrame
          label={thread.name}
          heading={
            isLead(thread) ? (
              <LeadTitle thread={thread} />
            ) : (
              <>
                {thread.swarmId !== null && (
                  <Link
                    className={buttonVariants({ variant: "ghost", size: "sm" })}
                    to="/threads/swarm/$swarmId"
                    params={{ swarmId: thread.swarmId }}
                  >
                    <ArrowLeft aria-hidden />
                    Back to swarm
                  </Link>
                )}
                <h1 className="truncate font-medium">
                  <ThreadName name={thread.name} />
                </h1>
                {startedBy !== undefined && <StartedByLead lead={startedBy} issue={thread.issue} />}
              </>
            )
          }
          pinnable={pane === null}
          details={
            thread.swarmId !== null
              ? null
              : {
                  place: thread.place,
                  repository: repositoryKey(thread.repository),
                  branch: thread.branch ?? undefined,
                  baseBranch: thread.baseBranch,
                  pullRequest,
                  subscriptions: <ThreadSubscriptions threadId={thread.id} />,
                  skillPacks: thread.skillPacks,
                  localSkills: thread.localSkills,
                  actions: paneChoices.map(({ id, label, icon: Icon, detail, open }) => (
                    <ThreadDetailsAction key={id} onNavigate={open}>
                      <Icon aria-hidden className="text-muted-foreground" />
                      <span className="truncate">{label}</span>
                      {detail}
                    </ThreadDetailsAction>
                  )),
                }
          }
        >
          <TranscriptProblem />
          <SidePanelLayout label="Pane layout" mainHidden={chatHidden}>
            <SidePanelMain>
              <FileLinks value={fileLinks}>
                <BrowserLinks value={browserLinks}>
                  <IssueLinks value={isLead(thread) ? openIssue : null}>
                    <ThreadChat thread={thread} place="thread" />
                  </IssueLinks>
                </BrowserLinks>
              </FileLinks>
            </SidePanelMain>
            {pane?.kind === "picker" && <PanePicker choices={paneChoices} onClose={closePane} />}
            {pane?.kind === "overview" && isLead(thread) && (
              <LeadPane lead={thread} onClose={closePane} />
            )}
            {pane?.kind === "changes" && (
              <ChangesPane
                thread={thread}
                changes={changes}
                wide={pane.wide}
                onWideChange={(wide) =>
                  setPane((current) =>
                    current?.kind === "changes" ? { kind: "changes", wide } : current,
                  )
                }
                onClose={closePane}
              />
            )}
            {pane?.kind === "file" && (
              <FilePane
                threadId={thread.id}
                path={pane.path}
                lastEnded={ended.lastEnded}
                onClose={closePane}
              />
            )}
            {pane?.kind === "browser" && (
              <BrowserPane
                readOnly={thread.swarmId !== null}
                threadId={thread.id}
                sandbox={Predicate.isTagged(thread.place, "sandbox")}
                lastEnded={ended.lastEnded}
                address={pane.address}
                onClose={closePane}
                ref={browserPane}
              />
            )}
            {pane?.kind === "pullRequest" && (
              <PullRequestPane
                key={referenceKey(pane.pullRequest)}
                pullRequest={pane.pullRequest}
                onClose={closePane}
              />
            )}
          </SidePanelLayout>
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

function ThreadTranscript(props: { thread: Thread; place: "thread" | "inbox" }) {
  const { thread } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const loadEarlier = useAtomSet(atoms.loadEarlier)

  const { turns, earlierTurns, status, atStart } = useAtomValue(
    transcriptViewAtom(activeTranscript),
  )

  const lead = isLead(thread) ? thread : null
  const waitingInInbox = props.place === "inbox" && turns.at(-1)?.parts.some(isWaiting) === true

  return (
    <Transcript
      turns={turns}
      earlierTurns={earlierTurns}
      onShowEarlier={loadEarlier}
      status={status}
      above={props.place === "thread" && lead !== null && atStart && <LeadIntro lead={lead} />}
      lead={lead}
      latestOnly={props.place === "inbox"}
      waitingInInbox={waitingInInbox}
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

function InboxReplyBox() {
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const waiting = useAtomValue(waitingInInboxAtom(activeTranscript))

  return !waiting && <ReplyBox />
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

export function ThreadChat(props: { thread: Thread; place: "thread" | "inbox" }) {
  const { thread } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const backgroundCalls = backgroundToolCallsAtom(activeTranscript)
  const lead = isLead(thread) ? thread : null
  const reach = thread.sandbox?.reach
  const readOnly = isGone(reach) ? goneExplanation(reach) : null
  const composer = props.place === "inbox" ? <InboxReplyBox /> : <Composer thread={thread} />

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <BackgroundToolCalls value={backgroundCalls}>
        <ThreadTranscript thread={thread} place={props.place} />
      </BackgroundToolCalls>
      <div
        ref={props.place === "thread" ? measureComposer : undefined}
        className={
          props.place === "thread"
            ? "absolute inset-x-6 bottom-4 z-10 mx-auto max-h-[80%] max-w-3xl overflow-y-auto rounded-lg bg-background/95 shadow-sm backdrop-blur-md [&>form]:p-0"
            : "contents"
        }
      >
        {props.place === "thread" && <ThreadReportChip threadId={thread.id} />}
        <ThreadAgentStatuses threadId={thread.id} />
        {props.place === "thread" && lead !== null && (
          <LeadDock key={thread.id} leadId={thread.id} />
        )}
        {reach === "unreachable" && <UnreachableNotice threadId={thread.id} />}
        {readOnly !== null ? (
          <output
            className={cn(threadColumn, "block w-full px-6 py-4 text-sm text-muted-foreground")}
          >
            {readOnly}
          </output>
        ) : thread.swarmId !== null ? (
          <PeerControls />
        ) : (
          composer
        )}
      </div>
    </div>
  )
}

function PeerControls() {
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const { queued, running } = useAtomValue(composerStateAtom(activeTranscript))
  const [stopping, stop] = useAtom(atoms.stop, { mode: "promiseExit" })
  const canceled = useAtomValue(atoms.cancelQueued)
  const started = useAtomValue(atoms.sendQueued)
  const problem = settledProblem(stopping) ?? settledProblem(canceled) ?? settledProblem(started)

  return (
    <div className="px-6 pb-4">
      {problem && <ProblemAlert problem={problem} />}
      {queued.length > 0 && <QueuedMessages queued={queued} running={running} />}
      <div
        className={cn(threadColumn, "flex items-center gap-2 pt-2 text-xs text-muted-foreground")}
      >
        <span className="mr-auto">Private transcript</span>
        {running && (
          <Button
            size="sm"
            variant="secondary"
            disabled={stopping.waiting}
            onClick={() => void stop()}
          >
            <Square aria-hidden className="fill-current" />
            Stop
          </Button>
        )}
      </div>
    </div>
  )
}

function ReplyBox() {
  const atoms = useThreadAtoms()
  const [composed, setComposed] = usePersistedComposer(atoms)
  const sent = useAtomValue(atoms.send)
  const send = useAtomSet(atoms.send, { mode: "promiseExit" })

  return (
    <MessageBox
      composed={composed}
      setComposed={setComposed}
      label="Reply"
      placeholder="Reply to the Thread"
      blocked={sent.waiting}
      problem={settledProblem(sent)}
      send={async (message) => Exit.isSuccess(await send({ ...message, feedback: [] }))}
      steer={null}
      recall={null}
      onStop={null}
      notice={null}
    />
  )
}

const waitingNames = {
  PermissionRequest: "Permission request",
  Question: "Question",
} as const

const composerPlaceholder = (
  running: boolean,
  waiting: RequestPart | undefined,
  idle = "Message the Thread",
) => {
  if (waiting !== undefined) return `Answer the ${waitingNames[waiting._tag]} above first`

  return running ? "Queue a message, or Steer the agent with ⌘Enter" : idle
}

function WaitingNotice(props: { waiting: RequestPart }) {
  const { waiting } = props

  const show = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-request-id]"))
      .find((card) => card.dataset.requestId === waiting.requestId && card.checkVisibility())
      ?.scrollIntoView({ behavior: "smooth", block: "center" })

  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      The Thread waits on your answer to its {waitingNames[waiting._tag]}.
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

function Composer(props: { thread: Thread }) {
  const { thread } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const state = useAtomValue(composerStateAtom(activeTranscript))
  const changed = useAtomValue(changeModelAtom(thread.id))
  const changeModel = useAtomSet(changeModelAtom(thread.id))
  const modeChanged = useAtomValue(changePermissionModeAtom(thread.id))
  const changePermissionMode = useAtomSet(changePermissionModeAtom(thread.id))
  const feedback = useFeedbackNotes(thread.id)

  const placeholder = isLead(thread) ? `Message ${thread.name}` : "Message the Thread"

  useMountWatch("Composer", thread.id)

  return (
    <ThreadComposerView
      running={state.running}
      waiting={state.waiting}
      queued={state.queued}
      recall={state.recall}
      feedback={feedback}
      idlePlaceholder={
        isLead(thread) && state.empty ? `What should ${thread.name} look after?` : placeholder
      }
      beam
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
              modes={harnessDefinitions[thread.harness].permissionModes}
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
        blocked={sent.waiting || steered.waiting || waiting !== undefined || editing}
        problem={
          settledProblem(sent) ??
          settledProblem(steered) ??
          settledProblem(stopped) ??
          settledProblem(canceled) ??
          settledProblem(sentNow) ??
          props.problem ??
          null
        }
        {...feedback}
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

function QueuedMessages(props: { queued: ReadonlyArray<QueuedMessage>; running: boolean }) {
  const atoms = useThreadAtoms()
  const cancel = useAtomSet(atoms.cancelQueued)
  const sendNow = useAtomSet(atoms.sendQueued)
  const [viewer] = useState(createImageViewer)

  return (
    <section aria-label="Queued messages" className={cn(threadColumn, "flex flex-col gap-1 pt-2")}>
      <p className="text-xs text-muted-foreground">
        {props.running ? "Starts when the agent finishes" : "Waiting until you send them"}
      </p>
      <QueueList>
        {props.queued.map((queued) => {
          const feedbackOnly = queued.message === ""

          const readable = feedbackOnly
            ? "Feedback notes without a message"
            : readableText(queued.message)

          return (
            <QueueItem key={queued.id} aria-label={readable}>
              <QueueItemRow>
                <QueueItemContent>
                  {feedbackOnly ? readable : <MessageText text={queued.message} />}
                  {queued.context !== null && (
                    <span className="block text-xs text-muted-foreground">
                      {sentFrom(queued.context)}
                    </span>
                  )}
                </QueueItemContent>
                <QueueItemActions>
                  {!props.running && (
                    <QueueItemAction
                      aria-label={`Send now: ${readable}`}
                      onClick={() => sendNow(queued.id)}
                    >
                      <ArrowUp />
                    </QueueItemAction>
                  )}
                  <QueueItemAction
                    aria-label={`Cancel: ${readable}`}
                    onClick={() => cancel(queued.id)}
                  >
                    <X />
                  </QueueItemAction>
                </QueueItemActions>
              </QueueItemRow>
              {queued.feedback.length > 0 && <SentFeedback feedback={queued.feedback} />}
              {queued.images.length > 0 && (
                <QueueItemAttachment>
                  {queued.images.map((_, index) => (
                    <Attachment
                      key={index}
                      images={queued.images}
                      index={index}
                      viewer={viewer}
                      className="size-8 rounded border object-cover"
                    />
                  ))}
                </QueueItemAttachment>
              )}
            </QueueItem>
          )
        })}
      </QueueList>
      <ImageViewer controller={viewer} />
    </section>
  )
}
