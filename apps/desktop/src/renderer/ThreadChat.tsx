import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  AgentHarness,
  type BackgroundTask,
  type Quote,
  type Thread,
  type Transcript as TranscriptModel,
  emptyTranscript,
  asksPermission,
  goneExplanation,
  harnessDefinitions,
  isHandoffMessage,
  isGone,
  isNothingUnsent,
  holdsTurn,
  type QueuedMessage,
  type RequestPart,
  type SentMessage,
  sentOf,
  type ThreadPlace,
  type Turn,
} from "@glass/contracts"
import { cn } from "cn"
import { Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  type ReactNode,
  use,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { Button } from "@/components/ui/button"
import { useMountWatch } from "./rendererEvents"
import { AgentStatuses } from "./AgentStatuses"
import { CiteReply } from "./CiteReply"
import { Transcript } from "./Transcript"
import { BackgroundToolCalls, emptyBackgroundCalls } from "./toolCalls"
import { threadColumn } from "./threadColumn"
import { isLead } from "./Leads"
import { LeadDock } from "./LeadDock"
import { LeadIntro } from "./LeadIntro"
import { hasLeadRequestsAtom } from "./leadRequests"
import { requestNames } from "./standing"
import {
  changeModelAtom,
  changePermissionModeAtom,
  harnessStatusesAtom,
  placeKey,
  reachSandboxAtom,
  type TranscriptResult,
} from "./threadsArea"
import { backendReachableAtom } from "./backend"
import { outbox, pendingReply, replyProblem, refusedReplies } from "./outbox"
import { usePersistedComposer } from "./composer"
import { useActiveTranscriptAtom, useThreadCommands, useThreadAtoms } from "./thread"
import { readableText } from "./Mentions"
import { type ComposerSuggestion, MessageBox } from "./MessageBox"
import { SideChatIntro } from "./SideChatIntro"
import { ModelPicker } from "./ModelPicker"
import { PermissionModePicker } from "./PermissionModePicker"
import { ProblemAlert } from "./ProblemAlert"
import { QuestionDock, questionsIn } from "./QuestionDock"
import { isArriving, QueuedMessages } from "./QueuedMessages"
import { type Problem, problemText, settledProblem, streamProblem } from "./problems"
import { justSentAtom, placeJustSent } from "./sentMessages"
import { shortcutLabel } from "./shortcutLabel"
import { useComposerFeedback } from "./useComposerFeedback"
import { type FeedbackNotesStore, useFeedbackNotes } from "./useFeedbackNotes"
import { markTurnSeenAtom } from "./needsYou"
import { useWindowFocused } from "./useWindowFocused"
import { InBackground } from "./inBackground"
import { TranscriptThread } from "./artifactView"

const lastSent = (
  turns: ReadonlyArray<Turn>,
  queued: ReadonlyArray<QueuedMessage>,
): SentMessage | null => {
  const turn = turns.at(-1)
  const steers = turn?.parts.flatMap((part) => (Predicate.isTagged(part, "Steer") ? [part] : []))
  const last = queued.at(-1) ?? steers?.at(-1) ?? turn

  return last === undefined || isNothingUnsent(last) ? null : sentOf(last)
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
  readonly backgroundTaskCount: number
  readonly setup: TranscriptModel["setup"]
  readonly atStart: boolean
}

const sameTranscriptView = (a: TranscriptViewState, b: TranscriptViewState) =>
  a.turns === b.turns &&
  a.earlierTurns === b.earlierTurns &&
  a.status === b.status &&
  a.backgroundTaskCount === b.backgroundTaskCount &&
  a.setup === b.setup &&
  a.atStart === b.atStart

const transcriptViewAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): TranscriptViewState => {
    const loaded = AsyncResult.value(result)

    const { turns, earlierTurns, status, backgroundTasks, setup } = Option.getOrElse(
      loaded,
      () => emptyTranscript,
    )

    return {
      turns,
      earlierTurns,
      status,
      backgroundTaskCount: backgroundTasks.length,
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
  readonly waiting: TranscriptModel["waiting"]
  readonly queued: ReadonlyArray<QueuedMessage>
  readonly recall: SentMessage | null
  readonly empty: boolean
  readonly lastHarness: AgentHarness | undefined
}

const sameSentMessage = (a: SentMessage | null, b: SentMessage | null) =>
  a === b || (a !== null && b !== null && a.message === b.message && a.images === b.images)

const sameComposerState = (a: ComposerState, b: ComposerState) =>
  a.running === b.running &&
  a.waiting === b.waiting &&
  a.queued === b.queued &&
  a.empty === b.empty &&
  a.lastHarness === b.lastHarness &&
  sameSentMessage(a.recall, b.recall)

const composerStateAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): ComposerState => {
    const { turns, waiting, queued } = Option.getOrElse(
      AsyncResult.value(result),
      () => emptyTranscript,
    )

    const last = turns.at(-1)

    return {
      running: last?.ended === null,
      waiting,
      queued,
      recall: lastSent(turns, queued),
      empty: turns.length === 0,
      lastHarness: last?.ranOn?.harness,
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

function ThreadTranscript(props: { thread: Thread; narrow: boolean }) {
  const { thread } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const loadEarlier = useAtomSet(atoms.loadEarlier)

  const { turns, earlierTurns, status, backgroundTaskCount, setup, atStart } = useAtomValue(
    transcriptViewAtom(activeTranscript),
  )

  const justSent = useAtomValue(justSentAtom(atoms.composerKey))
  const lead = isLead(thread) ? thread : null

  return (
    <Transcript
      turns={turns}
      earlierTurns={earlierTurns}
      onShowEarlier={loadEarlier}
      status={status}
      backgroundTaskCount={backgroundTaskCount}
      setup={setup}
      above={
        atStart &&
        ((lead !== null && <LeadIntro lead={lead} />) ||
          (thread.sideChat !== null && <SideChatIntro threadId={thread.sideChat.of} />))
      }
      lead={lead}
      narrow={props.narrow}
      justSent={justSent}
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

const notDockedAtom = Atom.make(false)

const asksAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result) =>
    Option.exists(AsyncResult.value(result), ({ waiting }) => questionsIn(waiting).length > 0),
  ),
)

export function ThreadChat(props: {
  thread: Thread
  narrow?: boolean
  notices?: ReactNode
  onAskInSideChat?: ((quote: Quote) => void) | undefined
}) {
  const { thread, narrow = false } = props
  const atoms = useThreadAtoms()
  const activeTranscript = useActiveTranscriptAtom(atoms)
  const backgroundCalls = backgroundToolCallsAtom(activeTranscript)
  const reach = thread.sandbox?.reach
  const readOnly = isGone(reach) ? goneExplanation(reach) : null

  const asksLead = useAtomValue(isLead(thread) ? hasLeadRequestsAtom(thread.id) : notDockedAtom)
  const asks = useAtomValue(asksAtom(activeTranscript))
  const docked = asksLead || (asks && readOnly === null)
  const dock = asksLead && <LeadDock key={thread.id} leadId={thread.id} />

  return (
    <div data-thread-chat className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <BackgroundToolCalls value={backgroundCalls}>
        <TranscriptThread value={thread}>
          <CiteReply
            threadId={thread.id}
            enabled={readOnly === null}
            onAskInSideChat={props.onAskInSideChat}
          >
            <ThreadTranscript thread={thread} narrow={narrow} />
          </CiteReply>
        </TranscriptThread>
      </BackgroundToolCalls>
      <div
        ref={measureComposer}
        className={cn(
          "clear-of-details absolute right-[calc(1.5rem+var(--details-room))] bottom-4 left-6 z-10 mx-auto max-h-[80%] max-w-3xl overflow-y-auto rounded-2xl @max-md/chat:inset-x-4 *:data-[slot=message-box]:px-0 *:data-[slot=message-box]:pb-0 *:data-[slot=message-box]:first:pt-0",
          docked ? "clear-beside-dock" : "bg-background/95 shadow-sm backdrop-blur-md",
        )}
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
          <Composer thread={thread} dock={dock} beam={!narrow} />
        )}
      </div>
    </div>
  )
}

const composerPlaceholder = (
  running: boolean,
  waiting: RequestPart | undefined,
  hasFeedback: boolean,
  idle = "Message the Thread",
) => {
  if (waiting !== undefined) return `Answer the ${requestNames[waiting._tag]} above first`

  if (hasFeedback) return `Message optional · Enter to ${running ? "queue" : "send"} notes`

  return running ? `Queue a message · ${shortcutLabel("Enter")} to Steer` : idle
}

function WaitingNotice(props: { waiting: RequestPart }) {
  const { waiting } = props
  const notice = useRef<HTMLParagraphElement>(null)
  const target = useRef<HTMLElement | null>(null)
  const [offscreen, setOffscreen] = useState(false)

  useLayoutEffect(() => {
    const chat = notice.current?.closest("[data-thread-chat]")
    const viewport = chat?.querySelector('[data-slot="message-scroller-viewport"]')

    const card = viewport?.querySelector<HTMLElement>(
      `[data-request-id="${CSS.escape(waiting.requestId)}"]`,
    )

    if (!viewport || !card) return undefined

    target.current = card
    let visibility: IntersectionObserver | undefined

    const resize = new ResizeObserver(() => {
      const inset = Number.parseFloat(getComputedStyle(viewport).scrollPaddingBottom) || 0
      visibility?.disconnect()
      visibility = new IntersectionObserver(
        ([entry]) => setOffscreen(entry?.isIntersecting === false),
        { root: viewport, rootMargin: `0px 0px -${inset}px` },
      )
      visibility.observe(card)
    })

    resize.observe(viewport)

    return () => {
      target.current = null
      resize.disconnect()
      visibility?.disconnect()
    }
  }, [waiting.requestId])

  const show = () => target.current?.scrollIntoView({ behavior: "smooth", block: "center" })

  return (
    <p
      ref={notice}
      hidden={!offscreen}
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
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

function useHarnessSwitch(thread: Thread, lastHarness: AgentHarness | undefined) {
  const changeModel = useAtomSet(changeModelAtom(thread.id))
  const statuses = AsyncResult.value(useAtomValue(harnessStatusesAtom(placeKey(thread.place))))
  const activeTranscript = useActiveTranscriptAtom(useThreadAtoms())
  const { backgroundTasks } = useAtomValue(agentStatusesStateAtom(activeTranscript))

  if (!Predicate.isTagged(thread.place, "local") || thread.sideChat !== null) return undefined

  const usable = Option.getOrUndefined(statuses)
  const switching = lastHarness !== undefined && lastHarness !== thread.harness

  return {
    options: AgentHarness.literals.filter(
      (harness) => harness === thread.harness || Predicate.isTagged(usable?.[harness], "Usable"),
    ),
    onChange: (harness: AgentHarness) => changeModel({ harness, model: null, effort: null }),
    notice: switching
      ? `${harnessDefinitions[thread.harness].name} takes over with your next message.${
          backgroundTasks.length > 0 ? " Background tasks will stop." : ""
        }`
      : undefined,
  }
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
  const harnessChoice = useHarnessSwitch(thread, state.lastHarness)

  const placeholder = isLead(thread)
    ? `Message ${thread.name}`
    : thread.sideChat === null
      ? "Message the Thread"
      : "Ask in this side chat"

  useMountWatch("Composer", thread.id)

  return (
    <ThreadComposerView
      threadId={thread.id}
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
      place={thread.place}
      pickers={
        <>
          <ModelPicker
            harness={thread.harness}
            placeKey={placeKey(thread.place)}
            model={thread.model}
            effort={thread.effort}
            onChange={(choice) => changeModel({ ...choice, harness: thread.harness })}
            {...(harnessChoice !== undefined && { harnessChoice })}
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
  waiting: TranscriptModel["waiting"]
  queued: ReadonlyArray<QueuedMessage>
  label?: string
  idlePlaceholder?: string
  textOnly?: boolean
  problem?: Problem | null
  pickers?: ReactNode
  place: ThreadPlace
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
      queued={queued}
      recall={lastSent(turns, queued)}
    />
  )
}

const SLOW_SEND_MS = 1000

function DeliveryNotice(props: { online: boolean }) {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_SEND_MS)

    return () => clearTimeout(timer)
  }, [])

  return (
    (slow || !props.online) && (
      <output className="block px-6 text-sm">
        {props.online ? "Sending…" : "Waiting for connection"}
      </output>
    )
  )
}

function ThreadComposerView(props: {
  threadId?: string
  running: boolean
  waiting: TranscriptModel["waiting"]
  queued: ReadonlyArray<QueuedMessage>
  recall: SentMessage | null
  dock?: ReactNode
  focusOnOpen?: boolean
  label?: string
  idlePlaceholder?: string
  textOnly?: boolean
  problem?: Problem | null
  pickers?: ReactNode
  place: ThreadPlace
  suggestions?: ReadonlyArray<ComposerSuggestion>
  feedback?: FeedbackNotesStore
  beam?: boolean
}) {
  const { running } = props
  const waiting = props.waiting.find(holdsTurn)
  const atoms = useThreadAtoms()
  const [composed, setComposed] = usePersistedComposer(atoms)
  const commands = useThreadCommands(atoms.commands, composed.message)
  const registry = useContext(RegistryContext)
  const online = useAtomValue(backendReachableAtom)
  const pending = useAtomValue(pendingReply(atoms.composerKey))
  const justSent = placeJustSent(useAtomValue(justSentAtom(atoms.composerKey)), running)
  const sending = justSent.queued
  const queued = props.queued.filter(({ id }) => justSent.steers.every((steer) => steer.id !== id))
  const recoverable = useAtomValue(refusedReplies(atoms.composerKey))
  const refused = useAtomValue(replyProblem(atoms.composerKey))
  const sent = useAtomValue(atoms.send)
  const send = useAtomSet(atoms.send, { mode: "promiseExit" })
  const steered = useAtomValue(atoms.steer)
  const inFlight = pending !== null || sent.waiting || steered.waiting
  const steer = useAtomSet(atoms.steer, { mode: "promiseExit" })
  const stopped = useAtomValue(atoms.stop)
  const stop = useAtomSet(atoms.stop)
  const canceled = useAtomValue(atoms.cancelQueued)
  const sentNow = useAtomValue(atoms.sendQueued)
  const sendQueued = useAtomSet(atoms.sendQueued)

  const canSendNow = (message: QueuedMessage) =>
    !running ||
    (waiting === undefined &&
      message.feedback.length === 0 &&
      !isArriving(message, running) &&
      !isHandoffMessage(message, props.threadId))

  const { editing, ...feedback } = useComposerFeedback(
    props.feedback,
    async (message) => Exit.isSuccess(await send(message)),
    async (message) => Exit.isSuccess(await steer(message)),
  )

  const hasFeedback = (props.feedback?.notes.length ?? 0) > 0
  const next = hasFeedback ? undefined : queued.find(canSendNow)

  return (
    <>
      {recoverable.map((reply) => (
        <div key={reply.input.messageId} className="flex items-center gap-2 px-6 text-sm">
          <span className="truncate">{readableText(reply.input.message) || "Feedback notes"}</span>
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
      {inFlight && <DeliveryNotice online={online} />}
      {queued.length + sending.length > 0 && (
        <QueuedMessages
          queued={queued}
          sending={sending}
          running={running}
          canSendNow={canSendNow}
          shortcutFor={isNothingUnsent(composed) ? next : undefined}
        />
      )}
      <MessageBox
        composerKey={atoms.composerKey}
        composed={composed}
        setComposed={setComposed}
        label={props.label ?? "Message"}
        textOnly={props.textOnly ?? false}
        placeholder={composerPlaceholder(running, waiting, hasFeedback, props.idlePlaceholder)}
        blocked={inFlight || waiting !== undefined || editing}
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
        dock={
          <>
            {props.dock}
            <QuestionDock waiting={props.waiting} />
          </>
        }
        sendNextQueued={
          next === undefined || sentNow.waiting ? undefined : () => sendQueued(next.id)
        }
        focusOnOpen={props.focusOnOpen ?? false}
        recall={props.recall}
        onStop={running ? () => stop() : null}
        beam={props.beam ?? false}
        notice={
          Predicate.isTagged(waiting, "PermissionRequest") && <WaitingNotice waiting={waiting} />
        }
        commands={commands}
        fileSource={atoms.fileSource}
        place={props.place}
        pickers={props.pickers}
        suggestions={props.suggestions ?? []}
      />
    </>
  )
}
