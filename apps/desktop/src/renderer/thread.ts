import { useAtomValue } from "@effect/atom-react"
import {
  type AgentCommand,
  type BackgroundTask,
  emptyTranscript,
  type ThreadMessageInput,
  type MessageInput,
  type RequestAnswer,
  type Transcript,
} from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { createContext, useContext, useEffect, useState } from "react"
import { InBackground } from "./inBackground"
import {
  ThreadRequest,
  threadCommandsAtom,
  unlistedCommands,
  type FileSource,
  type TranscriptResult,
  answerRequestAtom,
  cachedTranscriptAtom,
  cancelQueuedAtom,
  dismissQuestionAtom,
  saveUnsent,
  sendQueuedAtom,
  steerAtom,
  loadEarlierTurnsAtom,
  stopTurnAtom,
  transcriptAtom,
  unsentMessageAtom,
} from "./threadsArea"
import { sendMessageAtom } from "./outbox"
import type { BackendError } from "./backend"
import type { PersistedComposer } from "./composer"

const COMMAND_PRELOAD_MS = 400

export function useThreadCommands(commands: ThreadAtoms["commands"], message: string) {
  const background = useContext(InBackground)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (background || ready) return undefined

    const timer = setTimeout(() => setReady(true), COMMAND_PRELOAD_MS)

    return () => clearTimeout(timer)
  }, [background, ready])

  const requested = !background && message.trimStart().startsWith("/")

  return useAtomValue(ready || requested ? commands : unlistedCommands)
}

export interface ThreadAtoms extends PersistedComposer {
  readonly transcript: Atom.Atom<TranscriptResult>
  readonly cachedTranscript: Atom.Atom<TranscriptResult>
  readonly loadEarlier: Atom.AtomResultFn<string, void, BackendError>
  readonly send: Atom.AtomResultFn<ThreadMessageInput, void, BackendError>
  readonly steer: Atom.AtomResultFn<MessageInput, void, BackendError>
  readonly stop: Atom.AtomResultFn<void, void, BackendError>
  readonly cancelQueued: Atom.AtomResultFn<string, void, BackendError>
  readonly sendQueued: Atom.AtomResultFn<string, void, BackendError>
  readonly answer: (requestId: string) => Atom.AtomResultFn<RequestAnswer, void, BackendError>
  readonly dismiss: (requestId: string) => Atom.AtomResultFn<void, void, BackendError>
  readonly commands: Atom.Atom<ReadonlyArray<AgentCommand>>
  readonly fileSource?: FileSource
}

export const threadAtoms = (threadId: string): ThreadAtoms => ({
  composerKey: threadId,
  transcript: transcriptAtom(threadId),
  cachedTranscript: cachedTranscriptAtom(threadId),
  loadEarlier: loadEarlierTurnsAtom(threadId),
  send: sendMessageAtom(threadId),
  steer: steerAtom(threadId),
  stop: stopTurnAtom(threadId),
  cancelQueued: cancelQueuedAtom(threadId),
  sendQueued: sendQueuedAtom(threadId),
  answer: (requestId) => answerRequestAtom(new ThreadRequest({ threadId, requestId })),
  dismiss: (requestId) => dismissQuestionAtom(new ThreadRequest({ threadId, requestId })),
  unsent: unsentMessageAtom(threadId),
  saveUnsent: (registry, composed) => saveUnsent(registry, threadId, composed),
  commands: threadCommandsAtom(threadId),
  fileSource: { threadId },
})

export const ThreadAtomsContext = createContext<ThreadAtoms | null>(null)

export const useThreadAtoms = () => {
  const atoms = useContext(ThreadAtomsContext)

  if (atoms === null) throw new Error("A transcript needs a ThreadAtomsContext above it")

  return atoms
}

export const useActiveTranscriptAtom = (atoms: ThreadAtoms) => {
  const background = useContext(InBackground)

  return background ? atoms.cachedTranscript : atoms.transcript
}

interface AgentStatusesState {
  readonly agentStatuses: Transcript["agentStatuses"]
  readonly backgroundTasks: ReadonlyArray<BackgroundTask>
}

const sameAgentStatusesState = (a: AgentStatusesState, b: AgentStatusesState) =>
  a.agentStatuses === b.agentStatuses && a.backgroundTasks === b.backgroundTasks

export const agentStatusesStateAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): AgentStatusesState => {
    const { agentStatuses, backgroundTasks } = Option.getOrElse(
      AsyncResult.value(result),
      () => emptyTranscript,
    )

    return { agentStatuses, backgroundTasks }
  }).pipe(Atom.withEquality(sameAgentStatusesState)),
)
