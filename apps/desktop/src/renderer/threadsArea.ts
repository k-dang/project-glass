import { RegistryContext, useAtomMount } from "@effect/atom-react"
import {
  type Thread,
  ThreadsRemoved,
  type ThreadPullRequest,
  type AgentCommand,
  type AgentHarness,
  type AgentModels,
  type HarnessStatus,
  type ThreadMessageInput,
  type ThreadPlace,
  applyTranscriptUpdate,
  emptyTranscript,
  type FollowedRepository,
  type Issue,
  type Lead,
  type MessageInput,
  type ModelChoice,
  type NewLead,
  type NewThread,
  type ChosenSkills,
  type FeedbackNote,
  type PermissionMode,
  type PlaceTag,
  type RequestAnswer,
  SandboxPlace,
  type SentMessage,
  type TurnEnd,
  type Transcript,
  type TranscriptUpdate,
  repositoryKey,
  localPlace,
  threadLists,
  nothingUnsent,
  harnessProblem,
  isSettledHarness,
  ThreadError,
} from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { Cause, Data, DateTime, Effect, Exit, Option, Predicate, Stream } from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { Cloud, Laptop, type LucideIcon } from "lucide-react"
import { useContext } from "react"
import { toast } from "@/components/ui/toast"
import { Backend, type BackendError, backendRuntime, backendRuntimeOf } from "./backend"
import { problemOf } from "./problems"
import type { PersistedComposer } from "./usePersistedComposer"

export const threadsPanelOpenAtom = Atom.make(true)

export const threadDetailsPinnedAtom = Atom.make(true).pipe(Atom.keepAlive)

export const settledOpenAtom = Atom.make(false).pipe(Atom.keepAlive)

export const foldedLeadsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
)

export interface LeadPane {
  readonly tab: string
  readonly shownIssue: number | null
}

export const leadPaneAtom = Atom.family((_leadId: string) =>
  Atom.make<LeadPane>({ tab: "overview", shownIssue: null }).pipe(Atom.keepAlive),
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

export const threadsAtom = backendRuntime
  .atom(threadLists(Stream.unwrap(Backend.useSync((backend) => backend.WatchThreads()))))
  .pipe(Atom.keepAlive)

export const failedRemovalsAtom = backendRuntime
  .atom(Stream.unwrap(Backend.useSync((backend) => backend.WatchFailedRemovals())))
  .pipe(Atom.keepAlive)

export const workingThreadsAtom = backendRuntime
  .atom(
    Stream.unwrap(Backend.useSync((backend) => backend.WatchWorkingThreads())).pipe(
      Stream.map((ids): ReadonlySet<string> => new Set(ids)),
    ),
  )
  .pipe(Atom.keepAlive)

export const unseenTurnsAtom = backendRuntime
  .atom(
    Stream.unwrap(Backend.useSync((backend) => backend.WatchUnseenTurns())).pipe(
      Stream.map(
        (unseen): ReadonlyMap<string, TurnEnd> =>
          new Map(unseen.map(({ threadId, ended }) => [threadId, ended])),
      ),
    ),
  )
  .pipe(Atom.keepAlive)

export const settledThreadsAtom = backendRuntime
  .atom(
    Stream.unwrap(Backend.useSync((backend) => backend.WatchSettledThreads())).pipe(
      Stream.map((ids): ReadonlySet<string> => new Set(ids)),
    ),
  )
  .pipe(Atom.keepAlive)

export const issuesAtom = backendRuntime
  .atom(Stream.unwrap(Backend.useSync((backend) => backend.WatchIssues())))
  .pipe(Atom.keepAlive)

const noIssues: ReadonlyArray<Issue> = []

export const leadIssuesAtom = Atom.family((leadId: string) =>
  Atom.make((get) =>
    Option.getOrElse(AsyncResult.value(get(issuesAtom)), () => noIssues)
      .filter((issue) => issue.leadId === leadId)
      .toSorted((a, b) => DateTime.Order(b.changedAt, a.changedAt)),
  ),
)

export const bringBackThreadAtom = backendRuntime.fn((threadId: string) =>
  Backend.use((backend) => backend.BringBackThread({ threadId })),
)

export const settleThreadAtom = backendRuntime.fn(
  (threadId: string) => Backend.use((backend) => backend.SettleThread({ threadId })),
  { concurrent: true },
)

export const threadPullRequestsAtom = backendRuntime
  .atom(
    Stream.unwrap(Backend.useSync((backend) => backend.WatchThreadPullRequests())).pipe(
      Stream.map(
        (listed): ReadonlyMap<string, ThreadPullRequest> =>
          new Map(listed.map((pullRequest) => [pullRequest.threadId, pullRequest])),
      ),
    ),
  )
  .pipe(Atom.keepAlive)

export const transcriptOf = <E, R>(updates: Stream.Stream<TranscriptUpdate, E, R>) =>
  updates.pipe(
    Stream.groupedWithin(Number.POSITIVE_INFINITY, FRAME),
    Stream.mapAccum(
      (): Transcript => emptyTranscript,
      (transcript, batch) => {
        const next = batch.reduce(applyTranscriptUpdate, transcript)

        return [next, [next]] as const
      },
    ),
  )

export const transcriptAtom = Atom.family((threadId: string) =>
  backendRuntime
    .atom(
      transcriptOf(
        Stream.unwrap(Backend.useSync((backend) => backend.WatchTranscript({ threadId }))),
      ),
    )
    .pipe(Atom.setIdleTTL(TRANSCRIPT_IDLE_TTL)),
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

export const feedbackNotesAtom = Atom.family((threadId: string) =>
  backendRuntime.atom(Backend.use((backend) => backend.ListFeedbackNotes({ threadId }))),
)

export type NoteEditor = "page" | "changes"

export const writtenFeedbackAtom = Atom.family((_threadId: string) =>
  Atom.make<ReadonlyArray<FeedbackNote> | null>(null),
)

export const noteEditorsAtom = Atom.family((_threadId: string) =>
  Atom.make<ReadonlyArray<NoteEditor>>([]),
)

export const localCheckoutsAtom = backendRuntime
  .atom(Backend.use((backend) => backend.ListLocalCheckouts()))
  .pipe(Atom.keepAlive)

class PlaceRepository extends Data.Class<{
  readonly placeKey: string
  readonly repository: FollowedRepository
}> {}

const keptWhenFromGitHub = <A>(at: PlaceRepository, atom: Atom.Atom<A>) =>
  Predicate.isTagged(placeOfKey(at.placeKey), "sandbox") ? atom.pipe(Atom.keepAlive) : atom

const newThreadDefaultBranchFamily = Atom.family((at: PlaceRepository) =>
  keptWhenFromGitHub(
    at,
    backendRuntime.atom(
      Backend.use((backend) =>
        backend.GetNewThreadDefaultBranch({
          place: placeOfKey(at.placeKey),
          repository: at.repository,
        }),
      ),
    ),
  ),
)

const newThreadBranchesFamily = Atom.family((at: PlaceRepository) =>
  keptWhenFromGitHub(
    at,
    backendRuntime.atom(
      Backend.use((backend) =>
        backend.ListNewThreadBranches({
          place: placeOfKey(at.placeKey),
          repository: at.repository,
        }),
      ),
    ),
  ),
)

export const newThreadDefaultBranchAtom = (key: string, repository: FollowedRepository) =>
  newThreadDefaultBranchFamily(new PlaceRepository({ placeKey: key, repository }))

export const newThreadBranchesAtom = (key: string, repository: FollowedRepository) =>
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
  backendRuntime
    .atom(
      Stream.unwrap(
        Backend.useSync((backend) => backend.WatchHarnesses({ place: placeOfKey(key) })),
      ),
    )
    .pipe(Atom.keepAlive),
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
  readonly repository: FollowedRepository
  readonly skills: ChosenSkills
}> {}

const COMPOSER_LISTING_IDLE_TTL = "5 minutes"

export const noCommands: ReadonlyArray<AgentCommand> = []

export const noFiles: ReadonlyArray<string> = []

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
          ...newThread.skills,
        }),
      ),
    ),
    noCommands,
  ),
)

export const newThreadCommandsAtom = (
  harness: AgentHarness,
  place: string,
  repository: FollowedRepository,
  skills: ChosenSkills,
) => newThreadCommandsFamily(new NewThreadOf({ harness, place, repository, skills }))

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

class NewThreadBranch extends Data.Class<{
  readonly place: string
  readonly repository: FollowedRepository
  readonly baseBranch: string
}> {}

const newThreadFilesFamily = Atom.family((branch: NewThreadBranch) =>
  listedOr(
    backendRuntime.atom(
      Backend.use((backend) =>
        backend.ListNewThreadFiles({
          place: placeOfKey(branch.place),
          repository: branch.repository,
          baseBranch: branch.baseBranch,
        }),
      ),
    ),
    noFiles,
  ),
)

export const newThreadFilesAtom = (
  place: string,
  repository: FollowedRepository,
  baseBranch: string,
) => newThreadFilesFamily(new NewThreadBranch({ place, repository, baseBranch }))

export const threadFilesAtom = Atom.family((threadId: string) =>
  relistedOnReachAtom(
    threadId,
    Backend.use((backend) => backend.ListThreadFiles({ threadId })),
    noFiles,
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

export const changeLeadAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((lead: Lead) =>
    Backend.use((backend) => backend.ChangeLead({ threadId, lead })),
  ),
)

export const leadNotesAtom = Atom.family((leadId: string) =>
  backendRuntime.atom(
    Stream.unwrap(Backend.useSync((backend) => backend.WatchNotes({ threadId: leadId }))),
  ),
)

export class LeadNote extends Data.Class<{
  readonly leadId: string
  readonly name: string
}> {}

export const writeNoteAtom = Atom.family(({ leadId, name }: LeadNote) =>
  backendRuntime.fn((write: { readonly text: string; readonly version: number }) =>
    Backend.use((backend) => backend.WriteNote({ threadId: leadId, name, ...write })),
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

const listedOnceCreated = <E>(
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

export const sendMessageAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((sent: ThreadMessageInput) =>
    Backend.use((backend) => backend.SendMessage({ threadId, ...sent })),
  ),
)

export const steerAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((sent: MessageInput) =>
    Backend.use((backend) => backend.Steer({ threadId, ...sent })),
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
  backendRuntime.fn((queuedMessageId: string) =>
    Backend.use((backend) => backend.SendQueuedMessage({ threadId, queuedMessageId })),
  ),
)

export const writtenAtom = Atom.family((_key: string) =>
  Atom.make<SentMessage | null>(null).pipe(Atom.keepAlive),
)

export const newThreadComposer: PersistedComposer = {
  composerKey: "new",
  unsent: backendRuntime.atom(Backend.use((backend) => backend.GetNewThreadUnsentMessage())),
  saveUnsent: (registry, composed) =>
    void backendRuntimeOf(registry).runPromiseExit(
      Backend.use((backend) => backend.SaveNewThreadUnsentMessage(composed)),
    ),
}

export const newThreadComposed = (registry: AtomRegistry.AtomRegistry) =>
  registry.get(writtenAtom(newThreadComposer.composerKey)) ??
  Option.getOrNull(AsyncResult.value(registry.get(newThreadComposer.unsent))) ??
  nothingUnsent

export function useStartThread() {
  const navigate = useNavigate()
  const registry = useContext(RegistryContext)

  useAtomMount(newThreadComposer.unsent)

  return (text: string | undefined, repository?: string) => {
    if (text !== undefined) {
      const composed = newThreadComposed(registry)
      const before = composed.message.trimEnd()

      registry.set(writtenAtom(newThreadComposer.composerKey), {
        ...composed,
        message: before === "" ? `${text} ` : `${before} ${text} `,
      })
    }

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

  if (Exit.isSuccess(exit) && Predicate.isTagged(thread.place, "sandbox"))
    void window.glass.forgetSandboxBrowser(thread.id).catch(() => undefined)

  return Exit.isSuccess(exit)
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

    return new ThreadsRemoved({ removed: [], kept: [] })
  }

  if (exit.value.removed.length > 0)
    toast({ type: "success", title: `Removed ${settledThreads(exit.value.removed.length)}` })

  return exit.value
}

const groupOrder: ReadonlyArray<PlaceTag> = ["local", "sandbox"]

export const groupThreads = (
  threads: ReadonlyArray<Thread>,
  starting: ReadonlyArray<StartingThread>,
) =>
  groupOrder.flatMap((machine) => {
    const onMachine = threads.filter((thread) => Predicate.isTagged(thread.place, machine))

    const startingHere = starting.filter(({ input }) => Predicate.isTagged(input.place, machine))

    if (onMachine.length === 0 && startingHere.length === 0) return []

    const byRepository = Map.groupBy(onMachine, (thread) => repositoryKey(thread.repository))

    return [{ machine, starting: startingHere, threads: [...byRepository.values()].flat() }]
  })

export const subscriptionsAtom = Atom.family((subscriber: string) =>
  backendRuntime.atom(
    Stream.unwrap(Backend.useSync((backend) => backend.WatchSubscriptions({ subscriber }))),
  ),
)

export const endSubscriptionAtom = Atom.family((subscriber: string) =>
  backendRuntime.fn((subscriptionId: string) =>
    Backend.use((backend) => backend.EndSubscription({ subscriber, subscriptionId })),
  ),
)
