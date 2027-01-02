import {
  ThreadContext,
  type ThreadMessageInput,
  type CapturedContext,
  type EndedGlobalChatSession,
  type MessageInput,
  type ModelChoice,
  PullRequestContext,
  type PullRequestRef,
  type RequestAnswer,
  sameReference,
} from "@glass/contracts"
import { Data, type DateTime, Effect, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  threadsAtom,
  noCommands,
  TRANSCRIPT_IDLE_TTL,
  type TranscriptResult,
  cachedTranscriptStream,
  transcriptOf,
} from "./threadsArea"
import { Backend, backendRuntime, backendRuntimeOf, watchBackend } from "./backend"
import type { ThreadAtoms } from "./thread"
import { showWhileSending, showWhileSendingQueued } from "./sentMessages"
import { openWorkspaceAtom } from "./reviewsArea"

export const globalChatOpenAtom = Atom.make(false).pipe(Atom.keepAlive)

export type Showing = Data.TaggedEnum<{
  Current: {}
  EndedSessions: {}
  EndedSession: { readonly session: EndedGlobalChatSession }
}>

export const Showing = Data.taggedEnum<Showing>()

export const globalChatShowingAtom = Atom.make<Showing>(Showing.Current()).pipe(Atom.keepAlive)

export const globalUnseenAtom = watchBackend((backend) => backend.WatchGlobalUnseen()).pipe(
  Atom.keepAlive,
)

export const markGlobalTurnSeenAtom = backendRuntime.fn((endedAt: DateTime.Utc) =>
  Backend.use((backend) => backend.MarkGlobalTurnSeen({ endedAt })),
)

export const globalModelAtom = backendRuntime
  .atom(Backend.use((backend) => backend.GetGlobalChatModel()))
  .pipe(Atom.keepAlive)

export const changeGlobalModelAtom = backendRuntime.fn((choice: ModelChoice, get) =>
  Backend.use((backend) => backend.ChangeGlobalChatModel(choice)).pipe(
    Effect.tap(() => Effect.sync(() => get.refresh(globalModelAtom))),
  ),
)

export const endedSessionsAtom = backendRuntime.atom(
  Backend.use((backend) => backend.ListEndedGlobalChatSessions()),
)

export const sessionTranscriptAtom = Atom.family((id: string) =>
  watchBackend((backend) => transcriptOf(backend.WatchGlobalChatSession({ id }))),
)

export const loadEarlierInSessionAtom = Atom.family((id: string) =>
  backendRuntime.fn((before: string) =>
    Backend.use((backend) => backend.LoadEarlierGlobalChatSessionTurns({ id, before })),
  ),
)

export const startGlobalFreshAtom = backendRuntime.fn((_: void, get) =>
  Backend.use((backend) => backend.StartGlobalChatFresh()).pipe(
    Effect.tap(() => Effect.sync(() => get.refresh(endedSessionsAtom))),
  ),
)

export type Viewed = Data.TaggedEnum<{
  PullRequest: { readonly ref: PullRequestRef }
  Thread: { readonly threadId: string }
}>

export const Viewed = Data.taggedEnum<Viewed>()

export const viewedAtom = Atom.make<Viewed | null>(null).pipe(Atom.keepAlive)

export const capturedContextAtom = Atom.make((get): CapturedContext | null => {
  const viewed = get(viewedAtom)

  if (viewed === null) return null

  return Viewed.$match(viewed, {
    PullRequest: ({ ref }) => {
      const workspace = Option.getOrNull(AsyncResult.value(get(openWorkspaceAtom)))?.workspace

      return workspace === undefined || !sameReference(workspace.pullRequest.ref, ref)
        ? null
        : PullRequestContext.make({
            pullRequest: workspace.pullRequest.ref,
            revision: workspace.revision,
          })
    },
    Thread: ({ threadId }) => {
      const thread = Option.getOrNull(AsyncResult.value(get(threadsAtom)))?.find(
        ({ id }) => id === threadId,
      )

      return thread === undefined
        ? null
        : ThreadContext.make({ threadId: thread.id, name: thread.name })
    },
  })
})

const sending = ({ message, images }: MessageInput, get: Atom.FnContext) => ({
  message,
  images,
  context: get(capturedContextAtom),
})

const globalCachedTranscriptAtom = Atom.make<TranscriptResult>(AsyncResult.initial(true)).pipe(
  Atom.setIdleTTL(TRANSCRIPT_IDLE_TTL),
)

const sentToGlobalChat = {
  composerKey: "global-chat",
  transcript: cachedTranscriptStream(globalCachedTranscriptAtom, (backend) =>
    backend.WatchGlobalTranscript(),
  ),
}

export const globalChat: ThreadAtoms = {
  ...sentToGlobalChat,
  cachedTranscript: globalCachedTranscriptAtom,
  loadEarlier: backendRuntime.fn((before: string) =>
    Backend.use((backend) => backend.LoadEarlierGlobalTurns({ before })),
  ),
  send: backendRuntime.fn((sent: ThreadMessageInput, get) => {
    const input = { messageId: crypto.randomUUID(), ...sending(sent, get) }

    return showWhileSending(
      get.registry,
      sentToGlobalChat,
      input,
      Backend.use((backend) => backend.SendGlobalMessage(input)),
    )
  }),
  steer: backendRuntime.fn((sent: MessageInput, get) => {
    const input = sending(sent, get)

    return showWhileSending(
      get.registry,
      sentToGlobalChat,
      input,
      Backend.use((backend) => backend.SteerGlobal(input)),
    )
  }),
  stop: backendRuntime.fn(() => Backend.use((backend) => backend.StopGlobalTurn())),
  cancelQueued: backendRuntime.fn((queuedMessageId: string) =>
    Backend.use((backend) => backend.CancelGlobalQueuedMessage({ queuedMessageId })),
  ),
  sendQueued: backendRuntime.fn((queuedMessageId: string, get) =>
    showWhileSendingQueued(
      get.registry,
      sentToGlobalChat,
      queuedMessageId,
      Backend.use((backend) => backend.SendGlobalQueuedMessage({ queuedMessageId })),
    ),
  ),
  answer: Atom.family((requestId: string) =>
    backendRuntime.fn((answer: RequestAnswer) =>
      Backend.use((backend) => backend.AnswerGlobalRequest({ requestId, answer })),
    ),
  ),
  dismiss: Atom.family((requestId: string) =>
    backendRuntime.fn(() => Backend.use((backend) => backend.DismissGlobalQuestion({ requestId }))),
  ),
  unsent: backendRuntime.atom(Backend.use((backend) => backend.GetGlobalUnsentMessage())),
  saveUnsent: (registry, composed) =>
    void backendRuntimeOf(registry).runPromiseExit(
      Backend.use((backend) => backend.SaveGlobalUnsentMessage(composed)),
    ),
  commands: Atom.make(noCommands),
}
