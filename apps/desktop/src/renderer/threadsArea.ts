import { RegistryContext } from "@effect/atom-react"
import {
  type Thread,
  type ThreadGroup,
  ThreadsRemoved,
  type ThreadPullRequest,
  type AgentCommand,
  type AgentHarness,
  type AgentModels,
  type HarnessStatus,
  type ThreadPlace,
  type ThreadStart,
  workplaceOf,
  applyTranscriptUpdate,
  emptyTranscript,
  type LeadChange,
  type MessageInput,
  type ModelChoice,
  type NewLead,
  type NewThread,
  type FeedbackNote,
  type PermissionMode,
  type PlaceTag,
  type RequestAnswer,
  SandboxPlace,
  type SentMessage,
  type ThreadStanding,
  type Transcript,
  type TranscriptUpdate,
  repositoryKey,
  localPlace,
  threadLists,
  listValues,
  harnessProblem,
  isSettledHarness,
  ThreadError,
  folderName,
  isOnGitHub,
  type ThreadRepository,
} from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import {
  Array as Arr,
  Cause,
  Data,
  DateTime,
  Effect,
  Exit,
  Option,
  Predicate,
  Stream,
} from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { Cloud, Laptop, type LucideIcon } from "lucide-react"
import { useContext } from "react"
import { toast } from "@/components/ui/toast"
import {
  Backend,
  type BackendError,
  backendRuntime,
  backendRuntimeOf,
  watchBackend,
} from "./backend"
import { changeOrToast } from "./changeOrToast"
import { localStorageBooleanAtom } from "./localStorageBooleanAtom"
import { problemOf } from "./problems"
import { newThreadComposer, updateComposed, withAdded } from "./composer"
import { showWhileSending, showWhileSendingQueued } from "./sentMessages"

export const threadsPanelDockedAtom = Atom.make(true)

export const threadsPanelOverlayAtom = Atom.make<boolean | null>(null)

export const threadsPanelOpenAtom = Atom.make(
  (get) => get(threadsPanelOverlayAtom) ?? get(threadsPanelDockedAtom),
)

export const renamingThreadAtom = Atom.make<string | null>(null)

export const threadDetailsPinnedAtom = localStorageBooleanAtom("glass.threadDetailsPinned", true)

export const workingOpenAtom = Atom.make(false).pipe(Atom.keepAlive)

export const settledOpenAtom = Atom.make(false).pipe(Atom.keepAlive)

export const foldedLeadsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
)

export const foldedGroupsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
)

export const openSettledGroupsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
)

export interface ThreadsListFolds {
  readonly working: boolean
  readonly settled: boolean
  readonly leads: ReadonlySet<string>
  readonly groups: ReadonlySet<string>
  readonly settledGroups: ReadonlySet<string>
}

export const threadsListFoldsAtom = Atom.make((get): ThreadsListFolds => ({
  working: get(workingOpenAtom),
  settled: get(settledOpenAtom),
  leads: get(foldedLeadsAtom),
  groups: get(foldedGroupsAtom),
  settledGroups: get(openSettledGroupsAtom),
}))

export type LeadPage = "threads" | "pullRequests" | "notes"

export const leadPageAtom = Atom.family((_leadId: string) =>
  Atom.make<LeadPage>("threads").pipe(Atom.keepAlive),
)

export const placeKey = (place: ThreadPlace) =>
  Predicate.isTagged(place, "sandbox") ? `sandbox:${place.providerId}` : place._tag

export const placeOfKey = (key: string): ThreadPlace =>
  key.startsWith("sandbox:")
    ? SandboxPlace.make({ providerId: key.slice("sandbox:".length) })
    : localPlace

export const placeNames: Record<PlaceTag, string> = { local: "Local", sandbox: "Sandbox" }

export const placeIcons: Record<PlaceTag, LucideIcon> = { local: Laptop, sandbox: Cloud }

export const TRANSCRIPT_IDLE_TTL = "5 minutes"

const FRAME = "16 millis"

export const threadsAtom = watchBackend((backend) => threadLists(backend.WatchThreads())).pipe(
  Atom.keepAlive,
)

export const failedRemovalsAtom = watchBackend((backend) => backend.WatchFailedRemovals()).pipe(
  Atom.keepAlive,
)

export const threadStandingsAtom = watchBackend((backend) =>
  backend.WatchThreadStandings().pipe(
    listValues,
    Stream.map(
      (standings): ReadonlyMap<string, ThreadStanding> =>
        new Map(standings.map(({ threadId, standing }) => [threadId, standing])),
    ),
  ),
).pipe(Atom.keepAlive)

const noThreads: ReadonlyArray<Thread> = []

export const threadsOfLeadAtom = Atom.family((leadId: string) =>
  Atom.make((get) =>
    Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => noThreads)
      .filter(({ startedBy }) => startedBy === leadId)
      .toSorted((a, b) => DateTime.Order(b.createdAt, a.createdAt)),
  ),
)

export const schedulesAtom = watchBackend((backend) => backend.WatchSchedules())

export const bringBackThread = (registry: AtomRegistry.AtomRegistry, thread: Thread) =>
  changeOrToast(
    registry,
    (backend) => backend.BringBackThread({ threadId: thread.id }),
    `Couldn't bring back ${thread.name}`,
  )

export const setThreadGroup = (
  registry: AtomRegistry.AtomRegistry,
  thread: Thread,
  group: ThreadGroup | null,
) =>
  changeOrToast(
    registry,
    (backend) => backend.SetThreadGroup({ threadId: thread.id, group }),
    group === null
      ? `Couldn't remove ${thread.name} from its group`
      : `Couldn't add ${thread.name} to ${group.name}`,
  )

export const ungroupThreads = (registry: AtomRegistry.AtomRegistry, group: ThreadGroup) =>
  changeOrToast(
    registry,
    (backend) => backend.UngroupThreads({ groupId: group.id }),
    `Couldn't ungroup ${group.name}`,
  )

export const renameThreadGroup = (registry: AtomRegistry.AtomRegistry, group: ThreadGroup) =>
  changeOrToast(
    registry,
    (backend) => backend.RenameThreadGroup(group),
    `Couldn't rename the group to ${group.name}`,
  )

export const settleThread = (registry: AtomRegistry.AtomRegistry, thread: Thread) =>
  changeOrToast(
    registry,
    (backend) => backend.SettleThread({ threadId: thread.id }),
    `Couldn't settle ${thread.name}`,
  )

export const markThreadUnread = (registry: AtomRegistry.AtomRegistry, thread: Thread) =>
  changeOrToast(
    registry,
    (backend) => backend.MarkTurnUnseen({ threadId: thread.id }),
    `Couldn't mark ${thread.name} unread`,
  )

export const threadPullRequestsAtom = watchBackend((backend) =>
  backend.WatchThreadPullRequests().pipe(
    listValues,
    Stream.map(
      (listed): ReadonlyMap<string, ReadonlyArray<ThreadPullRequest>> =>
        new Map(Object.entries(Arr.groupBy(listed, ({ threadId }) => threadId))),
    ),
  ),
).pipe(Atom.keepAlive)

const noPullRequests: ReadonlyArray<ThreadPullRequest> = []

export const pullRequestsOfThreadAtom = Atom.make((get) => {
  const all = Option.getOrUndefined(AsyncResult.value(get(threadPullRequestsAtom)))

  return (threadId: string) => all?.get(threadId) ?? noPullRequests
})

export const transcriptOf = <E, R>(
  updates: Stream.Stream<TranscriptUpdate, E, R>,
  shown: () => Transcript = () => emptyTranscript,
) =>
  updates.pipe(
    Stream.groupedWithin(Number.POSITIVE_INFINITY, FRAME),
    Stream.mapAccum(shown, (transcript, batch) => {
      const next = batch.reduce(applyTranscriptUpdate, transcript)

      return [next, [next]] as const
    }),
  )

export type TranscriptResult = AsyncResult.AsyncResult<
  Transcript,
  BackendError | Cause.NoSuchElementError
>

const mergeCachedTranscript = (
  result: TranscriptResult,
  previous: Option.Option<Transcript>,
): TranscriptResult => {
  if (AsyncResult.isSuccess(result) || Option.isNone(previous)) return result

  if (AsyncResult.isInitial(result))
    return AsyncResult.success(previous.value, { waiting: result.waiting })

  return AsyncResult.failure(result.cause, {
    previousSuccess: Option.some(AsyncResult.success(previous.value)),
    waiting: result.waiting,
  })
}

export const cachedTranscriptStream = (
  cached: Atom.Writable<TranscriptResult, TranscriptResult>,
  watch: (backend: Backend["Service"]) => Stream.Stream<TranscriptUpdate, BackendError, Backend>,
): Atom.Atom<TranscriptResult> => {
  const live = watchBackend((backend, get) =>
    transcriptOf(watch(backend), () =>
      Option.getOrElse(AsyncResult.value(get.once(cached)), () => emptyTranscript),
    ),
  )

  return Atom.transform(live, (get) => {
    get.mount(cached)

    const apply = (result: TranscriptResult) => {
      if (AsyncResult.isSuccess(result)) get.set(cached, result)

      return mergeCachedTranscript(result, AsyncResult.value(get.once(cached)))
    }

    const initial = apply(get.once(live))

    get.subscribe(live, (result) => {
      get.setSelf(apply(result))
    })

    return initial
  })
}

export const cachedTranscriptAtom = Atom.family((_threadId: string) =>
  Atom.make<TranscriptResult>(AsyncResult.initial(true)).pipe(Atom.setIdleTTL(TRANSCRIPT_IDLE_TTL)),
)

export const transcriptAtom = Atom.family((threadId: string) =>
  cachedTranscriptStream(cachedTranscriptAtom(threadId), (backend) =>
    backend.WatchTranscript({ threadId }),
  ),
)

export const loadEarlierTurnsAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((before: string) =>
    Backend.use((backend) => backend.LoadEarlierTurns({ threadId, before })),
  ),
)

export class ThreadChangesKey extends Data.Class<{
  readonly threadId: string
  readonly lastEnded: string | null
}> {}

export const threadChangesAtom = Atom.family(({ threadId }: ThreadChangesKey) =>
  backendRuntime.atom(Backend.use((backend) => backend.GetThreadChanges({ threadId }))),
)

export const pendingChanges = Atom.make(AsyncResult.initial(true))

export const feedbackNotesAtom = Atom.family((threadId: string) =>
  backendRuntime.atom(Backend.use((backend) => backend.ListFeedbackNotes({ threadId }))),
)

export const writtenFeedbackAtom = Atom.family((_threadId: string) =>
  Atom.make<ReadonlyArray<FeedbackNote> | null>(null),
)

export const currentFeedbackAtom = Atom.family((threadId: string) =>
  Atom.make((get): ReadonlyArray<FeedbackNote> => {
    const listed = get(feedbackNotesAtom(threadId))

    return get(writtenFeedbackAtom(threadId)) ?? (AsyncResult.isSuccess(listed) ? listed.value : [])
  }),
)

export const noteEditorsAtom = Atom.family((_threadId: string) =>
  Atom.make<ReadonlyArray<string>>([]),
)

export const localCheckoutsAtom = Atom.optimistic(
  backendRuntime.atom(Backend.use((backend) => backend.ListLocalCheckouts())),
).pipe(Atom.keepAlive)

class PlaceRepository extends Data.Class<{
  readonly placeKey: string
  readonly repository: ThreadRepository
}> {}

const newThreadDefaultBranchFamily = Atom.family((at: PlaceRepository) =>
  backendRuntime.atom(
    Backend.use((backend) =>
      backend.GetNewThreadDefaultBranch({
        place: placeOfKey(at.placeKey),
        repository: at.repository,
      }),
    ),
  ),
)

const newThreadBranchesFamily = Atom.family((at: PlaceRepository) =>
  backendRuntime.atom(
    Backend.use((backend) =>
      backend.ListNewThreadBranches({
        place: placeOfKey(at.placeKey),
        repository: at.repository,
      }),
    ),
  ),
)

export const newThreadDefaultBranchAtom = (key: string, repository: ThreadRepository) =>
  newThreadDefaultBranchFamily(new PlaceRepository({ placeKey: key, repository }))

export const newThreadBranchesAtom = (key: string, repository: ThreadRepository) =>
  newThreadBranchesFamily(new PlaceRepository({ placeKey: key, repository }))

export const sandboxProvidersAtom = backendRuntime
  .atom(Backend.use((backend) => backend.ListSandboxProviders()))
  .pipe(Atom.keepAlive)

export const linkCheckoutAtom = backendRuntime.fn((path: string, get) =>
  Backend.use((backend) => backend.LinkLocalCheckout({ path })).pipe(
    Effect.tap(() => Effect.sync(() => get.refresh(localCheckoutsAtom))),
  ),
)

class HarnessPlace extends Data.Class<{
  readonly harness: AgentHarness
  readonly placeKey: string
}> {}

export const harnessStatusesAtom = Atom.family((key: string) =>
  watchBackend((backend) => backend.WatchHarnesses({ place: placeOfKey(key) })).pipe(
    Atom.keepAlive,
  ),
)

export const refreshHarnessesAtom = backendRuntime.fn(
  (at: { readonly harnesses: ReadonlyArray<AgentHarness>; readonly placeKey: string }) =>
    Backend.use((backend) =>
      Effect.forEach(
        at.harnesses,
        (harness) => backend.RefreshHarness({ harness, place: placeOfKey(at.placeKey) }),
        { concurrency: "unbounded", discard: true },
      ),
    ),
)

const modelsOf = (
  harness: AgentHarness,
  status: HarnessStatus | undefined,
): AsyncResult.AsyncResult<AgentModels, BackendError> => {
  if (!isSettledHarness(status)) return AsyncResult.initial(true)

  if (Predicate.isTagged(status, "Usable")) return AsyncResult.success(status.models)

  return AsyncResult.fail(new ThreadError({ message: harnessProblem(harness, status) }))
}

const harnessModelsAtom = Atom.family((at: HarnessPlace) =>
  Atom.make((get): AsyncResult.AsyncResult<AgentModels, BackendError> => {
    const listed = get(harnessStatusesAtom(at.placeKey))

    if (AsyncResult.isFailure(listed))
      return AsyncResult.failure(
        Cause.map(listed.cause, (error) =>
          Cause.isNoSuchElementError(error)
            ? new ThreadError({ message: "Glass stopped listing Agent harnesses. Try again." })
            : error,
        ),
      )

    if (AsyncResult.isInitial(listed)) return AsyncResult.initial(true)

    return modelsOf(at.harness, listed.value[at.harness])
  }),
)

export const agentModelsAtom = (harness: AgentHarness, key: string) =>
  harnessModelsAtom(new HarnessPlace({ harness, placeKey: key }))

class NewThreadOf extends Data.Class<{
  readonly harness: AgentHarness
  readonly place: string
  readonly repository: ThreadRepository | null
  readonly localSkills: boolean
}> {}

const COMPOSER_LISTING_IDLE_TTL = "5 minutes"

export const noCommands: ReadonlyArray<AgentCommand> = []

export const unlistedCommands = Atom.make(noCommands)

const listedOr = <A>(
  listing: Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<A>, unknown>>,
  none: ReadonlyArray<A>,
) =>
  Atom.map(listing, (listed) => Option.getOrElse(AsyncResult.value(listed), () => none)).pipe(
    Atom.setIdleTTL(COMPOSER_LISTING_IDLE_TTL),
  )

const newThreadCommandsFamily = Atom.family((newThread: NewThreadOf) =>
  listedOr(
    backendRuntime.atom(
      Backend.use((backend) =>
        backend.ListNewThreadCommands({
          harness: newThread.harness,
          place: placeOfKey(newThread.place),
          repository: newThread.repository,
          localSkills: newThread.localSkills,
        }),
      ),
    ),
    noCommands,
  ),
)

export const newThreadCommandsAtom = (
  harness: AgentHarness,
  place: string,
  repository: ThreadRepository | null,
  localSkills: boolean,
) => newThreadCommandsFamily(new NewThreadOf({ harness, place, repository, localSkills }))

const sandboxReachableAtom = Atom.family((threadId: string) =>
  Atom.make((get) =>
    Option.match(AsyncResult.value(get(threadsAtom)), {
      onNone: () => false,
      onSome: (threads) =>
        threads.find(({ id }) => id === threadId)?.sandbox?.reach === "reachable",
    }),
  ),
)

const relistedOnReachAtom = <A>(
  threadId: string,
  list: Effect.Effect<ReadonlyArray<A>, BackendError, Backend>,
  none: ReadonlyArray<A>,
) =>
  listedOr(
    backendRuntime.atom((get) => {
      get(sandboxReachableAtom(threadId))

      return list
    }),
    none,
  )

export const threadCommandsAtom = Atom.family((threadId: string) =>
  relistedOnReachAtom(
    threadId,
    Backend.use((backend) => backend.ListThreadCommands({ threadId })),
    noCommands,
  ),
)

export type FileSource =
  | { readonly threadId: string }
  | { readonly place: ThreadPlace; readonly from: ThreadStart }

const noFiles: ReadonlyArray<string> = []

export const unlistedFiles = Atom.make(noFiles)

export const mentionFilesAtom = Atom.family(
  ({ source, query }: { source: FileSource; query: string }) =>
    backendRuntime
      .atom((get): Effect.Effect<ReadonlyArray<string>, BackendError, Backend> => {
        if ("threadId" in source) {
          get(sandboxReachableAtom(source.threadId))

          return Backend.use((backend) => backend.SearchThreadFiles({ ...source, query }))
        }

        return Backend.use((backend) => backend.SearchNewThreadFiles({ ...source, query }))
      })
      .pipe(
        Atom.map((listed) =>
          AsyncResult.isInitial(listed)
            ? null
            : Option.getOrElse(AsyncResult.value(listed), () => noFiles),
        ),
        Atom.setIdleTTL("5 seconds"),
      ),
)

export const changeModelAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((choice: ModelChoice) =>
    Backend.use((backend) => backend.ChangeThreadModel({ threadId, ...choice })),
  ),
)

export const permissionModeNames: Record<PermissionMode, string> = {
  default: "Default",
  acceptEdits: "Accept edits",
  auto: "Auto",
  bypassPermissions: "Bypass",
}

export const changeLead = (
  registry: AtomRegistry.AtomRegistry,
  thread: Thread,
  change: LeadChange,
) =>
  changeOrToast(
    registry,
    (backend) => backend.ChangeLead({ threadId: thread.id, change }),
    `Couldn't change ${thread.name}'s mark or color`,
  )

export const leadNotesAtom = Atom.family((leadId: string) =>
  watchBackend((backend) => backend.WatchNotes({ threadId: leadId })),
)

export class LeadNote extends Data.Class<{
  readonly leadId: string
  readonly name: string
}> {}

export const writeNoteAtom = Atom.family(({ leadId, name }: LeadNote) =>
  backendRuntime.fn((write: { readonly text: string; readonly version: number | null }) =>
    Backend.use((backend) => backend.WriteNote({ threadId: leadId, name, ...write })),
  ),
)

export const deleteNoteAtom = Atom.family(({ leadId, name }: LeadNote) =>
  backendRuntime.fn((version: number) =>
    Backend.use((backend) => backend.DeleteNote({ threadId: leadId, name, version })),
  ),
)

export const changePermissionModeAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((permissionMode: PermissionMode) =>
    Backend.use((backend) => backend.ChangePermissionMode({ threadId, permissionMode })),
  ),
)

export class ThreadRequest extends Data.Class<{
  readonly threadId: string
  readonly requestId: string
}> {}

export const answerRequestAtom = Atom.family((request: ThreadRequest) =>
  backendRuntime.fn((answer: RequestAnswer) =>
    Backend.use((backend) =>
      backend.AnswerRequest({
        threadId: request.threadId,
        requestId: request.requestId,
        answer,
      }),
    ),
  ),
)

export const dismissQuestionAtom = Atom.family((request: ThreadRequest) =>
  backendRuntime.fn(() =>
    Backend.use((backend) =>
      backend.DismissQuestion({ threadId: request.threadId, requestId: request.requestId }),
    ),
  ),
)

export const listedOnceCreated = <E>(
  registry: AtomRegistry.AtomRegistry,
  create: Effect.Effect<Thread, E, Backend>,
) =>
  backendRuntimeOf(registry).runPromiseExit(
    Effect.gen(function* () {
      const created = yield* create

      yield* Effect.all(
        [
          AtomRegistry.toStreamResult(registry, threadsAtom).pipe(
            Stream.filter((threads) => threads.some(({ id }) => id === created.id)),
            Stream.runHead,
            Effect.ignore,
          ),
          AtomRegistry.toStreamResult(registry, threadStandingsAtom).pipe(
            Stream.filter((standings) => standings.has(created.id)),
            Stream.runHead,
            Effect.ignore,
          ),
          AtomRegistry.getResult(registry, transcriptAtom(created.id)).pipe(Effect.ignore),
        ],
        { concurrency: "unbounded", discard: true },
      )

      return created
    }),
  )

export interface StartingThread {
  readonly startId: string
  readonly input: NewThread
  readonly threadId: string | null
}

export const startingThreadsAtom = Atom.make<ReadonlyArray<StartingThread>>([]).pipe(Atom.keepAlive)

export const createThread = async (registry: AtomRegistry.AtomRegistry, input: NewThread) => {
  const startId = crypto.randomUUID()

  registry.update(startingThreadsAtom, (all) => [{ startId, input, threadId: null }, ...all])

  try {
    return await listedOnceCreated(
      registry,
      Backend.use((backend) => backend.CreateThread(input)).pipe(
        Effect.tap(({ id }) =>
          Effect.sync(() =>
            registry.update(startingThreadsAtom, (all) =>
              all.map((start) => (start.startId === startId ? { ...start, threadId: id } : start)),
            ),
          ),
        ),
      ),
    )
  } finally {
    registry.update(startingThreadsAtom, (all) => all.filter((start) => start.startId !== startId))
  }
}

export const createLead = (registry: AtomRegistry.AtomRegistry, input: NewLead) =>
  listedOnceCreated(
    registry,
    Backend.use((backend) => backend.CreateLead(input)),
  )

export const steerAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((sent: MessageInput, get) =>
    showWhileSending(
      get.registry,
      { composerKey: threadId, transcript: transcriptAtom(threadId) },
      sent,
      Backend.use((backend) => backend.Steer({ threadId, ...sent })),
    ),
  ),
)

export const stopTurnAtom = Atom.family((threadId: string) =>
  backendRuntime.fn(() => Backend.use((backend) => backend.StopTurn({ threadId }))),
)

export class ThreadBackgroundTask extends Data.Class<{
  readonly threadId: string
  readonly taskId: string
}> {}

export const stopBackgroundTaskAtom = Atom.family((task: ThreadBackgroundTask) =>
  backendRuntime.fn(() =>
    Backend.use((backend) =>
      backend.StopBackgroundTask({ threadId: task.threadId, taskId: task.taskId }),
    ),
  ),
)

export const reachSandboxAtom = Atom.family((threadId: string) =>
  backendRuntime.fn(() => Backend.use((backend) => backend.ReachSandbox({ threadId }))),
)

export const cancelQueuedAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((queuedMessageId: string, get) =>
    Backend.use((backend) => backend.CancelQueuedMessage({ threadId, queuedMessageId })).pipe(
      Effect.tap((unsent) => Effect.sync(() => get.set(writtenFeedbackAtom(threadId), unsent))),
      Effect.asVoid,
    ),
  ),
)

export const sendQueuedAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((queuedMessageId: string, get) =>
    showWhileSendingQueued(
      get.registry,
      { composerKey: threadId, transcript: transcriptAtom(threadId) },
      queuedMessageId,
      Backend.use((backend) => backend.SendQueuedMessage({ threadId, queuedMessageId })),
    ),
  ),
)

export function useStartThread() {
  const navigate = useNavigate()
  const registry = useContext(RegistryContext)

  return (add: string | ((written: string) => string | undefined), repository?: string) => {
    void updateComposed(registry, newThreadComposer, (composed) => {
      const text = Predicate.isString(add) ? add : add(composed.message)

      return text === undefined
        ? composed
        : { ...composed, message: withAdded(composed.message, text) }
    })

    void navigate({
      to: "/threads/new",
      search: repository === undefined ? {} : { repository },
    })
  }
}

export const unsentMessageAtom = Atom.family((threadId: string) =>
  backendRuntime.atom(Backend.use((backend) => backend.GetUnsentMessage({ threadId }))),
)

export const saveUnsent = (
  registry: AtomRegistry.AtomRegistry,
  threadId: string,
  composed: SentMessage,
) =>
  void backendRuntimeOf(registry).runPromiseExit(
    Backend.use((backend) => backend.SaveUnsentMessage({ threadId, ...composed })),
  )

export const removeThread = async (registry: AtomRegistry.AtomRegistry, thread: Thread) => {
  const exit = await backendRuntimeOf(registry).runPromiseExit(
    Backend.use((backend) => backend.RemoveThread({ threadId: thread.id })),
  )

  if (Exit.isFailure(exit))
    toast({
      type: "error",
      title: `Couldn't remove ${thread.name}`,
      description: problemOf(exit.cause).detail,
    })

  return Exit.isSuccess(exit)
}

export const renameThread = async (
  registry: AtomRegistry.AtomRegistry,
  thread: Thread,
  name: string,
) => {
  const exit = await backendRuntimeOf(registry).runPromiseExit(
    Backend.use((backend) => backend.RenameThread({ threadId: thread.id, name })),
  )

  if (Exit.isFailure(exit))
    toast({
      type: "error",
      title: `Couldn't rename ${thread.name}`,
      description: problemOf(exit.cause).detail,
    })
}

const settledThreads = (count: number) =>
  count === 1 ? "1 Settled Thread" : `${count} Settled Threads`

export const removeSettledThreads = async (
  registry: AtomRegistry.AtomRegistry,
  threads: ReadonlyArray<Thread>,
  force: boolean,
) => {
  const exit = await backendRuntimeOf(registry).runPromiseExit(
    Backend.use((backend) =>
      backend.RemoveSettledThreads({ threadIds: threads.map(({ id }) => id), force }),
    ),
  )

  if (Exit.isFailure(exit)) {
    toast({
      type: "error",
      title: "Couldn't remove the Settled Threads",
      description: problemOf(exit.cause).detail,
    })

    return new ThreadsRemoved({ removed: [], kept: [], skipped: [], failed: [] })
  }

  const { removed, kept, skipped, failed } = exit.value

  if (kept.length || skipped.length || failed.length) {
    const summary = [
      removed.length && `${removed.length} removed`,
      kept.length && `${kept.length} kept`,
      skipped.length && `${skipped.length} skipped`,
      failed.length && `${failed.length} failed`,
    ].filter(Boolean)

    toast({
      type: failed.length ? "error" : "info",
      title: `Settled Threads: ${summary.join(", ")}`,
    })
  } else if (removed.length) {
    toast({ type: "success", title: `Removed ${settledThreads(removed.length)}` })
  }

  return exit.value
}

export const repositoryName = (repository: ThreadRepository | null | undefined) => {
  if (!repository) return "No repository"

  return isOnGitHub(repository) ? repositoryKey(repository) : folderName(repository)
}

const groupOrder: ReadonlyArray<PlaceTag> = ["local", "sandbox"]

export interface GroupedThreads extends ThreadGroup {
  readonly members: ReadonlyArray<Thread>
}

export type SidebarRow = Thread | GroupedThreads

export const groupThreads = (
  threads: ReadonlyArray<Thread>,
  groups: ReadonlyArray<GroupedThreads>,
): ReadonlyArray<{ machine: PlaceTag; rows: ReadonlyArray<SidebarRow> }> =>
  groupOrder.flatMap((machine) => {
    const isHere = (thread: Thread | undefined) => Predicate.isTagged(thread?.place, machine)
    const onMachine = threads.filter(isHere)
    const groupsHere = groups.filter(({ members }) => isHere(members[0]))

    if (onMachine.length + groupsHere.length === 0) return []

    const byRepository = Map.groupBy(onMachine, (thread) => {
      const workplace = workplaceOf(thread)

      return workplace && repositoryKey(workplace)
    })

    return [{ machine, rows: [...groupsHere, ...[...byRepository.values()].flat()] }]
  })

export const subscriptionsAtom = Atom.family((subscriber: string) =>
  watchBackend((backend) => backend.WatchSubscriptions({ subscriber })),
)

export const endSubscription = (
  registry: AtomRegistry.AtomRegistry,
  ended: { readonly subscriber: string; readonly subscriptionId: string },
  fullName: string,
) =>
  changeOrToast(registry, (backend) => backend.EndSubscription(ended), `Couldn't end ${fullName}`)
