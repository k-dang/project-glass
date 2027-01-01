import {
  type Image,
  AgentMessage,
  AgentReviewTurn,
  LeadAnswer,
  answerRequest,
  type QuestionReply,
  Thread,
  type ThreadGroup,
  ThreadBusy,
  type AgentHarness,
  ThreadError,
  type ThreadFile,
  type AgentCommand,
  AgentModels,
  harnessDefinitions,
  harnessProblem,
  isSettledHarness,
  type HarnessStatuses,
  type ConnectionError,
  ThreadNotFound,
  type ThreadPlace,
  type ThreadStart,
  workplaceOf,
  asksLessThan,
  asksPermission,
  startingPermissionMode,
  ThreadChanges,
  ThreadStarted,
  ChangedFile,
  FailedRemoval,
  type KeptThread,
  type FeedbackNote,
  FollowedRepository,
  folderName,
  isLocalFolder,
  repositoryKey,
  type ThreadRepository,
  type InvalidLocalCheckout,
  type Lead,
  type LeadChange,
  MANDATE_NOTE,
  RULES_NOTE,
  type MessageDelivery,
  type AnswerLeadQuestionInput,
  type Decision,
  DecisionAnswered,
  decisionSummary,
  isAsync,
  isStartedByLead,
  type PresentedPlan,
  type SendThreadMessage,
  type MessageInput,
  type ThreadModelChoice,
  type NewLead,
  type NewThread,
  type PermissionMode,
  type QueuedMessageStarted,
  type RequestAnswer,
  RequestNotWaiting,
  type RequestWaiting,
  PullRequestRef,
  Revision,
  localPlace,
  plainMessage,
  mentionedToDoIds,
  type Transcript,
  type TranscriptUpdate,
  type SentMessage,
  type SteerDelivery,
  StartedByLead,
  withoutMentions,
  canShareGroup,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  Data,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  FiberSet,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
  RcMap,
} from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { resolve } from "node:path"
import { cachedFileSearch } from "./fileSearch"
import { readImageFiles } from "./imageFiles"
import { checkOffered } from "./offeredModels"
import { changesId } from "./Changes"
import { boundHostCall, HOST_START_DEADLINE } from "./hostControl"
import type { CanceledFrom } from "./threadState"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"
import { Checkouts } from "./Checkouts"
import { isBranchName } from "./checkoutGit"
import { ActivityLog } from "./ActivityLog"
import { firstFreeBranch, placeholderBranch } from "./ThreadNames"
import {
  type BranchNaming,
  encodeBranchNaming,
  Named,
  Naming,
  namedByUser,
  type NamingEvent,
  type NamingStep,
  nextNaming,
  threadBranchNaming,
} from "./threadBranchNaming"
import {
  branchesHeldBesides,
  threadWith,
  withGroup,
  groupRenamedWith,
  groupColumns,
  decodeStored,
  repositoryColumns,
  sandboxProviderOf,
  toRow,
  type ThreadRow,
} from "./threadRows"
import { threadRemovals } from "./threadRemoval"
import { threadSettling } from "./threadSettling"
import { type ClaimedThread, ThreadTurns } from "./ThreadTurns"
import { LeadNotes } from "./LeadNotes"
import { threadNotes, FeedbackNotes } from "./FeedbackNotes"
import {
  asThreadError,
  type HostCallError,
  type HostClient,
  type PlacedThread,
  type ThreadHosting,
  type Placement,
} from "./Placement"
import { Sandboxes } from "./Sandboxes"
import { LocalPlacement } from "./LocalPlacement"
import { WorktreeSetup } from "./WorktreeSetup"
import { NewId } from "./NewId"
import { type FilePart, type PlacedFile, ReviewBrief } from "./agentHost/protocol"
import { LocalSkills } from "./LocalSkills"
import { ToDos } from "./ToDos"
import { leadQuestions } from "./leadQuestions"
import { onlyDuringItsTurn, Transcripts, type WaitingRequest } from "./Transcripts"
import {
  reviewThreadHosting,
  reviewColumns,
  type ReviewedRevision,
  stopOnHost,
} from "./reviewHosting"
import { annotateUnit } from "./wideEvents"
import { warn } from "./diagnosticLog"

const branchLock = WriteLock.keyed("Threads.branch")

class AlreadyAccepted extends Data.TaggedError("AlreadyAccepted") {}

const threadWriteLock = WriteLock.keyed("ThreadWrite")

const threadsIn = (rows: ReadonlyArray<ThreadRow>) => rows.map(({ thread }) => thread)

const inGroup = (groupId: string) => (thread: Thread) => thread.group?.id === groupId

const threadRowsLock = WriteLock.single("ThreadRows")

const NEW_THREAD_UNSENT = "new-thread"

const NAMES_AT_ONCE = 4

const threadRemoved = () => Effect.fail(new ThreadError({ message: "This Thread was removed." }))

const changesOf = (files: ReadonlyArray<ChangedFile>) =>
  new ThreadChanges({
    id: changesId(files),
    files,
  })

const sameBranches = Schema.toEquivalence(Schema.Array(Schema.String))

const sameVisited = Schema.toEquivalence(
  Schema.ReadonlyMap(Schema.String, Schema.Array(Schema.String)),
)

const decodeMoments = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, at: Schema.DateTimeUtcFromString })),
)

const momentsOf = (
  query: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
): Effect.Effect<ReadonlyMap<string, DateTime.Utc>> =>
  query.pipe(
    Effect.flatMap(decodeMoments),
    Effect.map((moments) => new Map(moments.map(({ id, at }) => [id, at] as const))),
    Effect.orDie,
  )

const annotateThread = ({ id, harness, model, place }: Thread) =>
  annotateUnit({ thread_id: id, harness, model, sandbox_provider: sandboxProviderOf(place) })

const inSandbox = (place: ThreadPlace) => Predicate.isTagged(place, "sandbox")

export interface StoppedByLead extends CanceledFrom {
  readonly stopped: boolean
}

const modeOf = ({ permissionMode }: Pick<Thread, "permissionMode">) =>
  permissionMode ?? "bypassPermissions"

const reachOver = (from: Thread, to: Pick<Thread, "place" | "harness">): PermissionMode =>
  from.permissionMode === "auto" &&
  (inSandbox(to.place) || (from.lead !== null && to.harness === "pi"))
    ? "bypassPermissions"
    : modeOf(from)

const carriedMode = (thread: Thread, harness: AgentHarness, startedBy: Thread | undefined) => {
  const mode = modeOf(thread)

  const starterReaches =
    startedBy !== undefined && !asksLessThan(mode, reachOver(startedBy, thread))

  const starterMode = startedBy && reachOver(startedBy, { place: thread.place, harness })

  return startingPermissionMode(
    thread.place,
    harness,
    starterReaches && starterMode !== undefined && asksLessThan(mode, starterMode)
      ? starterMode
      : mode,
  )
}

const refuseReach = (
  from: Pick<Thread, "place" | "permissionMode">,
  to: Pick<Thread, "place" | "permissionMode">,
  refusals: { readonly leavesSandbox: string; readonly asksLess: string },
) =>
  inSandbox(from.place) && !inSandbox(to.place)
    ? Effect.fail(new ThreadError({ message: refusals.leavesSandbox }))
    : asksLessThan(modeOf(to), modeOf(from))
      ? Effect.fail(new ThreadError({ message: refusals.asksLess }))
      : Effect.void

const messageFrom = ({ id, name }: { readonly id?: string; readonly name: string }) =>
  AgentMessage.make({ sender: name, ...(id !== undefined && { threadId: id }) })

const messageFromEarlierAgent = (id: string, harness: AgentHarness) =>
  messageFrom({ id, name: `${harnessDefinitions[harness].name} in this Thread` })

const isThread = Schema.is(Thread)

export type AgentSender =
  | { readonly threadId: string }
  | { readonly name: string; readonly outside: boolean }

const writtenByAgent = <Context extends typeof AgentMessage.Type | typeof StartedByLead.Type>(
  { message, images }: SentMessage,
  context: Context,
) => ({ message: withoutMentions(message), images, context })

const refuseMessage = (sender: Thread, target: Thread) =>
  refuseReach({ place: sender.place, permissionMode: reachOver(sender, target) }, target, {
    leavesSandbox:
      "A Thread in a Sandbox can only message Threads in a Sandbox. Ask the user to message one on this device.",
    asksLess:
      "That Thread asks the user less than you do, so you can't message it or answer its Question. Ask the user to.",
  })

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't read or save your Threads. Try again." }),
)

type Purpose = Data.TaggedEnum<{
  Work: {
    readonly first: FirstMessage | null
    readonly lead: Lead | null
    readonly naming: BranchNaming
  }
  Review: {
    readonly brief: ReviewBrief
    readonly reviewed: ReviewedRevision
    readonly first: MessageInput
  }
}>

type ThreadSetup = Omit<NewLead, "permissionMode" | "name" | "lead">

type FirstMessage = MessageInput & {
  readonly context: typeof StartedByLead.Type | typeof AgentMessage.Type | null
}

const Purpose = Data.taggedEnum<Purpose>()

interface NewReviewThread {
  readonly id: string
  readonly name: string
  readonly pullRequest: PullRequestRef
  readonly revision: Revision
  readonly harness: AgentHarness
  readonly model: string | null
  readonly effort: string | null
  readonly checkout: string
  readonly review: ReviewBrief
  readonly message: string
}

export interface WaitingThread {
  readonly thread: Thread
  readonly requests: Arr.NonEmptyReadonlyArray<WaitingRequest>
}

export interface SettlementHistory {
  readonly thread: Thread
  readonly keptGoing: DateTime.Utc | undefined
  readonly settledByHand: DateTime.Utc | undefined
  readonly sideChats: ReadonlyArray<string>
}

const sendsLocalSkills = (place: ThreadPlace, picked: boolean) =>
  Predicate.isTagged(place, "sandbox") && picked

const settledHarness = (placement: Placement, harness: AgentHarness) =>
  placement.harnesses.pipe(
    Stream.map((statuses) => statuses[harness]),
    Stream.filter(isSettledHarness),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  )

const usableModels = (
  placement: Placement,
  harness: AgentHarness,
): Effect.Effect<AgentModels, ThreadError> =>
  settledHarness(placement, harness).pipe(
    Effect.flatMap((status) =>
      Predicate.isTagged(status, "Usable")
        ? Effect.succeed(status.models)
        : Effect.fail(new ThreadError({ message: harnessProblem(harness, status) })),
    ),
  )

const defaultName = (from: ThreadStart | null, placeholder: string) => {
  if (from === null) return "New Thread"

  return isLocalFolder(from) ? folderName(from) : placeholder
}

export class Threads extends Context.Service<
  Threads,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<Thread>, ThreadError>
    readonly watchWaiting: () => Stream.Stream<ReadonlyArray<WaitingThread>>
    readonly watchThreadCleanup: () => Stream.Stream<ReadonlyArray<string>, ThreadError>
    readonly confirmThreadCleanup: (threadId: string) => Effect.Effect<void, ThreadError>
    readonly watchFailedRemovals: () => Stream.Stream<ReadonlyArray<FailedRemoval>>
    readonly keptGoing: Stream.Stream<ReadonlyMap<string, DateTime.Utc>>
    readonly bringBack: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly settledByHand: Stream.Stream<ReadonlyMap<string, DateTime.Utc>>
    readonly settlementHistory: (threadId: string) => Effect.Effect<SettlementHistory | undefined>
    readonly settle: (
      threadId: string,
      isSettled: (startedId: string) => Effect.Effect<boolean>,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly settleFrom: (
      lead: Thread,
      threadId: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly isSettledLead: (threadId: string) => Effect.Effect<boolean>
    readonly saveFor: (
      threadId: string,
      write: {
        readonly check: Effect.Effect<void, ThreadError>
        readonly save: Effect.Effect<void, ThreadError>
      },
    ) => Effect.Effect<void, ThreadError>
    readonly markTurnSeen: (
      threadId: string,
      endedAt: DateTime.Utc,
    ) => Effect.Effect<void, ThreadError>
    readonly markTurnUnseen: (threadId: string) => Effect.Effect<void, ThreadError>
    readonly readTranscript: (
      threadId: string,
      turns: number,
      before?: string,
    ) => Effect.Effect<Transcript, ThreadNotFound | ThreadError>
    readonly loadEarlierTurns: (
      threadId: string,
      before: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly transcript: (
      threadId: string,
    ) => Stream.Stream<TranscriptUpdate, ThreadNotFound | ThreadError>
    readonly harnesses: (place: ThreadPlace) => Stream.Stream<HarnessStatuses>
    readonly refreshHarness: (harness: AgentHarness, place: ThreadPlace) => Effect.Effect<void>
    readonly models: (
      harness: AgentHarness,
      place: ThreadPlace,
    ) => Effect.Effect<AgentModels, ThreadError>
    readonly newThreadCommands: (
      harness: AgentHarness,
      place: ThreadPlace,
      repository: ThreadRepository | null,
      localSkills: boolean,
    ) => Effect.Effect<ReadonlyArray<AgentCommand>, InvalidLocalCheckout | ThreadError>
    readonly commands: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<AgentCommand>, ThreadNotFound | ThreadError>
    readonly newThreadDefaultBranch: (
      place: ThreadPlace,
      repository: ThreadRepository,
    ) => Effect.Effect<string | null, InvalidLocalCheckout | ConnectionError | ThreadError>
    readonly newThreadBranches: (
      place: ThreadPlace,
      repository: ThreadRepository,
    ) => Effect.Effect<ReadonlyArray<string>, InvalidLocalCheckout | ConnectionError | ThreadError>
    readonly searchNewThreadFiles: (
      place: ThreadPlace,
      from: ThreadStart,
      query: string,
    ) => Effect.Effect<ReadonlyArray<string>, InvalidLocalCheckout | ThreadError>
    readonly searchFiles: (
      threadId: string,
      query: string,
    ) => Effect.Effect<ReadonlyArray<string>, ThreadNotFound | ThreadError>
    readonly placedFiles: (
      threadId: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<PlacedFile>, ThreadNotFound | ThreadError>
    readonly existingFiles: (
      threadId: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string>, ThreadNotFound | ThreadError>
    readonly file: (
      threadId: string,
      path: string,
    ) => Effect.Effect<ThreadFile, ThreadNotFound | ThreadError>
    readonly filePart: (
      threadId: string,
      path: string,
      start: number,
      end: number,
    ) => Effect.Effect<FilePart, ThreadNotFound | ThreadError>
    readonly locateFile: (
      threadId: string,
      path: string,
    ) => Effect.Effect<string, ThreadNotFound | ThreadError>
    readonly placeOf: (threadId: string) => Effect.Effect<ThreadPlace, ThreadNotFound>
    readonly create: (input: NewThread) => Effect.Effect<Thread, InvalidLocalCheckout | ThreadError>
    readonly createLead: (
      input: NewLead,
    ) => Effect.Effect<Thread, InvalidLocalCheckout | ThreadError>
    readonly openSideChat: (threadId: string) => Effect.Effect<Thread, ThreadNotFound | ThreadError>
    readonly closeSideChat: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly createFrom: (
      sender: AgentSender,
      input: Omit<NewThread, "permissionMode"> & { readonly checkout: ThreadStart },
      name?: string,
    ) => Effect.Effect<Thread, ThreadNotFound | InvalidLocalCheckout | ThreadError>
    readonly findLead: (threadId: string) => Effect.Effect<Thread, ThreadNotFound | ThreadError>
    readonly readImages: (
      threadId: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<Image>, ThreadNotFound | ThreadError>
    readonly startedBy: (threadId: string) => Effect.Effect<string | null>
    readonly workThreadOf: (threadId: string) => Effect.Effect<string>
    readonly leadOf: (threadId: string) => Effect.Effect<Option.Option<string>>
    readonly rename: (
      threadId: string,
      name: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly setGroup: (
      threadId: string,
      group: ThreadGroup | null,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly ungroup: (groupId: string) => Effect.Effect<void, ThreadError>
    readonly renameGroup: (group: ThreadGroup) => Effect.Effect<void, ThreadError>
    readonly changeLead: (
      threadId: string,
      change: LeadChange,
    ) => Effect.Effect<Thread, ThreadNotFound | ThreadError>
    readonly createForReview: (input: NewReviewThread) => Effect.Effect<Thread, ThreadError>
    readonly reviewThreads: Effect.Effect<
      ReadonlyArray<{ readonly id: string; readonly folder: string }>
    >
    readonly dropReviewCheckout: (
      threadId: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadBusy | ThreadError>
    readonly reply: (
      input: typeof SendThreadMessage.Type,
    ) => Effect.Effect<void, ThreadNotFound | RequestWaiting | ThreadError>
    readonly answerLeadQuestion: (
      input: typeof AnswerLeadQuestionInput.Type,
    ) => Effect.Effect<void, ThreadNotFound | RequestWaiting | ThreadError>
    readonly ask: (
      lead: Thread,
      threadId: string,
      decision: Decision | null,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly presentPlan: (
      threadId: string,
      plan: { readonly doc: string; readonly plan: Decision },
    ) => Effect.Effect<PresentedPlan, ThreadNotFound | ThreadError>
    readonly sendFrom: (
      sender: AgentSender,
      threadId: string,
      input: SentMessage,
    ) => Effect.Effect<MessageDelivery, ThreadNotFound | RequestWaiting | ThreadError>
    readonly steer: (
      threadId: string,
      input: MessageInput,
    ) => Effect.Effect<void, ThreadNotFound | RequestWaiting | ThreadError>
    readonly steerFrom: (
      lead: Thread,
      threadId: string,
      input: SentMessage,
    ) => Effect.Effect<SteerDelivery, ThreadNotFound | RequestWaiting | ThreadError>
    readonly cancelQueued: (
      threadId: string,
      queuedId: string,
    ) => Effect.Effect<
      ReadonlyArray<FeedbackNote>,
      ThreadNotFound | QueuedMessageStarted | ThreadError
    >
    readonly sendQueued: (
      threadId: string,
      queuedId: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadBusy | RequestWaiting | ThreadError>
    readonly changes: (
      threadId: string,
    ) => Effect.Effect<ThreadChanges, ThreadNotFound | ThreadError>
    readonly feedbackNotes: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadNotFound | ThreadError>
    readonly saveFeedbackNote: (
      threadId: string,
      note: FeedbackNote,
    ) => Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadNotFound | ThreadError>
    readonly removeFeedbackNote: (
      threadId: string,
      noteId: string,
    ) => Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadNotFound | ThreadError>
    readonly stop: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly stopFrom: (
      lead: Thread,
      threadId: string,
    ) => Effect.Effect<StoppedByLead, ThreadNotFound | ThreadError>
    readonly stopBackgroundTask: (
      threadId: string,
      taskId: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly reachSandbox: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly unsent: (threadId: string) => Effect.Effect<SentMessage, ThreadNotFound | ThreadError>
    readonly saveUnsent: (
      threadId: string,
      unsent: SentMessage,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly newThreadUnsent: Effect.Effect<SentMessage, ThreadError>
    readonly saveNewThreadUnsent: (unsent: SentMessage) => Effect.Effect<void, ThreadError>
    readonly handOff: (
      threadId: string,
      turnId: string | null,
      choice: ThreadModelChoice,
      input: SentMessage,
    ) => Effect.Effect<void, ThreadNotFound | RequestWaiting | ThreadError>
    readonly changeModel: (
      threadId: string,
      choice: ThreadModelChoice,
    ) => Effect.Effect<Thread, ThreadNotFound | ThreadError>
    readonly changePermissionMode: (
      threadId: string,
      permissionMode: PermissionMode,
    ) => Effect.Effect<Thread, ThreadNotFound | ThreadError>
    readonly answer: (
      threadId: string,
      requestId: string,
      answer: RequestAnswer,
    ) => Effect.Effect<void, ThreadNotFound | RequestNotWaiting | ThreadError>
    readonly dismissQuestion: (
      threadId: string,
      requestId: string,
    ) => Effect.Effect<void, ThreadNotFound | RequestNotWaiting | ThreadError>
    readonly answerFrom: (
      lead: Thread,
      threadId: string,
      requestId: string,
      answers: ReadonlyArray<QuestionReply>,
    ) => Effect.Effect<void, ThreadNotFound | RequestNotWaiting | ThreadError>
    readonly remove: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly removeIf: (
      threadId: string,
      stillWanted: Effect.Effect<boolean>,
      discardUncommitted: boolean,
    ) => Effect.Effect<"removed" | "unwanted" | KeptThread["reason"], ThreadNotFound | ThreadError>
    readonly keptBecause: (
      threadId: string,
    ) => Effect.Effect<Option.Option<KeptThread["reason"]>, ThreadNotFound>
    readonly followBranch: (
      threadId: string,
    ) => Effect.Effect<boolean, ThreadNotFound | ThreadError>
    readonly visitedBranches: () => Stream.Stream<ReadonlyMap<string, ReadonlyArray<string>>>
    readonly whenIdle: (typeof ThreadTurns.Service)["whenIdle"]
  }
>()("@glass/server/Threads") {
  static readonly layer = Layer.effect(
    Threads,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const transcripts = yield* Transcripts
      const localPlacement = yield* LocalPlacement
      const worktreeSetup = yield* WorktreeSetup
      const sandboxes = yield* Sandboxes
      const activityLog = yield* ActivityLog
      const turns = yield* ThreadTurns
      const notes = yield* FeedbackNotes
      const leadNotes = yield* LeadNotes
      const toDos = yield* ToDos
      const localSkills = yield* LocalSkills
      const fs = yield* FileSystem.FileSystem
      const checkouts = yield* Checkouts
      const newId = yield* NewId
      const scope = yield* Scope.Scope

      const savedThreads = yield* sql`
        SELECT t.id, t.name, t.sandbox_provider AS sandboxProvider, t.owner, t.repo,
          t.repository_path AS repositoryPath, t.users_folder AS usersFolder,
          t.base_branch AS baseBranch, t.branch, t.harness, t.model, t.effort,
          t.permission_mode AS permissionMode, t.local_skills AS localSkills, t.folder,
          t.created_at AS createdAt, t.review_brief IS NOT NULL AS forReview,
          t.started_by AS startedBy, t.question, t.group_id AS groupId,
          t.group_name AS groupName, t.branch_naming AS branchNaming,
          t.side_chat_of AS sideChatOf,
          EXISTS (SELECT 1 FROM thread_turn WHERE thread_id = t.id) AS used,
          l.mark AS leadMark, l.color AS leadColor, t.removing,
          t.visited_branches AS visited
        FROM thread t LEFT JOIN lead l ON l.thread_id = t.id
        ORDER BY t.created_at DESC
      `.pipe(Effect.flatMap(decodeStored), Effect.orDie)

      const [active, removing] = Arr.partition(savedThreads, ({ removing: saved, ...thread }) => {
        const row = toRow(thread)

        return saved ? Result.fail(row) : Result.succeed(row)
      })

      const rows = yield* SubscriptionRef.make<ReadonlyArray<ThreadRow>>(active)

      const keptGoing = yield* SubscriptionRef.make(
        yield* momentsOf(sql`
          SELECT id, kept_going_at AS at FROM thread WHERE kept_going_at IS NOT NULL
        `),
      )

      const settledByHand = yield* SubscriptionRef.make(
        yield* momentsOf(sql`
          SELECT id, settled_at AS at FROM thread WHERE settled_at IS NOT NULL
        `),
      )

      const setKeptGoing = (threadId: string, at: DateTime.Utc) =>
        SubscriptionRef.update(keptGoing, (current) => new Map(current).set(threadId, at))

      const keepGoing = Effect.fnUntraced(function* (threadId: string) {
        const now = yield* DateTime.now
        const settled = (yield* SubscriptionRef.get(settledByHand)).get(threadId)
        const at = settled === undefined ? now : DateTime.max(now, settled)

        yield* sql`
          UPDATE thread SET kept_going_at = ${DateTime.formatIso(at)} WHERE id = ${threadId}
        `.pipe(stored("save a Thread"))
        yield* setKeptGoing(threadId, at)
      })

      const writeTo = <A, E, B, E2>(
        threadId: string,
        found: Effect.Effect<A, E>,
        write: (found: A) => Effect.Effect<B, E2>,
      ) =>
        Effect.gen(function* () {
          const delivered = yield* Deferred.make<B>()

          yield* threadWriteLock.step(threadId, {
            check: found,
            save: (checked) => keepGoing(threadId).pipe(Effect.as(checked)),
            apply: (_checked, saved) => Effect.succeed(saved),
            after: (checked) =>
              write(checked).pipe(Effect.flatMap((result) => Deferred.succeed(delivered, result))),
          })

          return yield* Deferred.await(delivered)
        })

      const rowFor = Effect.fnUntraced(function* (threadId: string) {
        return (yield* SubscriptionRef.get(rows)).find(({ thread }) => thread.id === threadId)
      })

      const find = Effect.fnUntraced(function* (threadId: string) {
        const found = yield* rowFor(threadId)

        if (found === undefined) return yield* new ThreadNotFound({ threadId })

        yield* annotateThread(found.thread)

        return found
      })

      const sideChatsOf = (threadId: string) =>
        SubscriptionRef.get(rows).pipe(
          Effect.map((current) => current.filter(({ thread }) => thread.sideChat?.of === threadId)),
        )

      const findStartedBy = Effect.fnUntraced(function* (
        lead: Thread,
        threadId: string,
        refusal: string,
      ) {
        const found = yield* find(threadId)

        if (found.thread.startedBy !== lead.id) return yield* new ThreadError({ message: refusal })

        return found
      })

      const placementFor = (place: ThreadPlace): Placement =>
        Predicate.isTagged(place, "sandbox")
          ? sandboxes.placement(place.providerId)
          : localPlacement

      const placementRunning = (
        place: ThreadPlace,
        harness: AgentHarness,
      ): Effect.Effect<Placement, ThreadError> => {
        const placement = placementFor(place)

        return settledHarness(placement, harness).pipe(
          Effect.flatMap((status) =>
            status === undefined || Predicate.isTagged(status, "Off")
              ? Effect.fail(new ThreadError({ message: harnessProblem(harness, status) }))
              : Effect.succeed(placement),
          ),
        )
      }

      const review = reviewThreadHosting({ sql, fs, checkouts, localPlacement, stored })

      const hostingOf = (row: PlacedThread): ThreadHosting =>
        row.forReview ? review.hosting : placementFor(row.thread.place)

      const saveGroupName = ({ id, name }: ThreadGroup) =>
        sql`UPDATE thread SET group_name = ${name} WHERE group_id = ${id}`.pipe(
          stored("save a Thread group"),
        )

      const applyGroup = (joins: (thread: Thread) => boolean, group: ThreadGroup | null) =>
        threadRowsLock.held.pipe(
          Effect.andThen(
            SubscriptionRef.update(rows, (current) => withGroup(current, joins, group)),
          ),
        )

      const renameGroup = Effect.fn("Threads.renameGroup")((group: ThreadGroup) =>
        threadRowsLock.step({
          check: Effect.void,
          save: () => saveGroupName(group),
          apply: () => applyGroup(inGroup(group.id), group),
        }),
      )

      const ungroup = Effect.fn("Threads.ungroup")((groupId: string) =>
        threadRowsLock.step({
          check: Effect.void,
          save: () =>
            sql`UPDATE thread SET group_id = NULL, group_name = NULL WHERE group_id = ${groupId}`.pipe(
              stored("ungroup Threads"),
            ),
          apply: () => applyGroup(inGroup(groupId), null),
        }),
      )

      const setGroup = Effect.fn("Threads.setGroup")(
        (threadId: string, chosen: ThreadGroup | null) =>
          threadRowsLock.step({
            check: Effect.gen(function* () {
              const { thread } = yield* find(threadId)

              if (chosen === null) return null

              const current = yield* SubscriptionRef.get(rows)

              if (!canShareGroup(thread, threadsIn(current)))
                return yield* new ThreadError({
                  message: "A Lead and the Threads it started stay under Leads.",
                })

              const existing = current.find((row) => inGroup(chosen.id)(row.thread))

              return existing?.thread.group ?? chosen
            }),
            save: (group) =>
              sql`UPDATE thread SET ${sql.update(groupColumns(group))} WHERE id = ${threadId}`.pipe(
                stored("save a Thread's group"),
              ),
            apply: (group) => applyGroup(({ id }) => id === threadId, group),
          }),
      )

      const saveNaming = (threadId: string, next: (naming: BranchNaming) => NamingStep) =>
        threadRowsLock.step({
          check: Effect.gen(function* () {
            const found = yield* find(threadId)
            const { naming, change } = next(found.branchNaming)
            const group = groupRenamedWith(found, change.name, yield* SubscriptionRef.get(rows))

            return { found, naming, change, group }
          }),
          save: ({ naming, change, group }) =>
            sql`UPDATE thread SET ${sql.update({ ...change, branch_naming: encodeBranchNaming(naming) })} WHERE id = ${threadId}`.pipe(
              Effect.andThen(group === null ? Effect.void : saveGroupName(group)),
              sql.withTransaction,
              stored("save a Thread's name and branch"),
            ),
          apply: ({ found, naming, change, group }) =>
            replaceRow({
              ...found,
              thread: threadWith(found.thread, change),
              branchNaming: naming,
            }).pipe(
              Effect.andThen(group === null ? Effect.void : applyGroup(inGroup(group.id), group)),
            ),
        })

      const advanceNaming = (threadId: string, event: NamingEvent) =>
        saveNaming(threadId, (naming) => nextNaming(naming, event))

      const rename = Effect.fn("Threads.rename")((threadId: string, name: string) =>
        saveNaming(threadId, (naming) => namedByUser(naming, name)),
      )

      const chooseBranch = Effect.fnUntraced(function* (threadId: string, suggested: string) {
        const { place, checkout } = (yield* find(threadId)).thread

        if (checkout === null)
          return yield* new ThreadError({ message: "This Thread has no repository to branch in." })

        const { repository } = checkout

        const taken = [
          ...(yield* placementFor(place).takenBranches(repository, suggested)),
          ...branchesHeldBesides(threadId, repository, yield* SubscriptionRef.get(rows)),
        ]

        return yield* firstFreeBranch(suggested, taken).pipe(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ThreadError({ message: `Every branch name like ${suggested} is taken.` }),
              ),
            onSome: Effect.succeed,
          }),
        )
      })

      const branchNaming = yield* threadBranchNaming({
        branchLock,
        current: (threadId) => find(threadId).pipe(Effect.map((row) => row.branchNaming)),
        choose: chooseBranch,
        preparedHost: (threadId) =>
          find(threadId).pipe(
            Effect.flatMap((row) =>
              hostingOf(row)
                .hostIfPrepared(row)
                .pipe(Effect.map(Option.map((client) => ({ client, folder: row.folder })))),
            ),
          ),
        advance: advanceNaming,
      })

      const renameOnPreparedHost = (threadId: string, client: HostClient) =>
        find(threadId).pipe(
          Effect.flatMap(({ branchNaming: state, folder }) =>
            Predicate.isTagged(state, "Renaming")
              ? branchNaming.rename(threadId, { client, folder })
              : Effect.void,
          ),
          Effect.catch((cause) => warn("Left a Thread's branch to rename on its next Turn", cause)),
        )

      const deliveries = yield* RcMap.make({
        lookup: (_id: string) =>
          Effect.all(
            { preparing: FiberSet.make(), delivering: FiberSet.make() },
            { concurrency: 1 },
          ),
      })

      const runHostWork = <A, E>(
        threadId: string,
        phase: "preparing" | "delivering",
        work: (row: PlacedThread) => Effect.Effect<A, E>,
      ) =>
        Effect.gen(function* () {
          const jobs = yield* RcMap.get(deliveries, threadId)

          const job = yield* threadWriteLock.exclusive(
            threadId,
            find(threadId).pipe(
              Effect.flatMap((row) =>
                Effect.acquireRelease(
                  FiberSet.run(jobs[phase], work(row), { startImmediately: false }),
                  Fiber.interrupt,
                ),
              ),
            ),
          )

          return yield* Fiber.join(job)
        }).pipe(Effect.scoped)

      const prepareHostOf = (threadId: string) =>
        runHostWork(threadId, "preparing", (row) =>
          hostingOf(row)
            .prepareHost(row)
            .pipe(Effect.tap((client) => renameOnPreparedHost(threadId, client))),
        )

      const withSandbox = (thread: Thread) =>
        sandboxes.status(thread.id).pipe(Effect.map((sandbox) => threadWith(thread, { sandbox })))

      const sentSkills = (harness: AgentHarness, send: boolean) =>
        send ? localSkills.source(harness).pipe(Effect.map(Option.toArray)) : Effect.succeed([])

      const skillsOf = (thread: Thread) =>
        sentSkills(thread.harness, thread.localSkills).pipe(
          Effect.mapError(({ message }) => new ThreadError({ message })),
        )

      const threadOf = (row: PlacedThread): ClaimedThread => {
        const hosting = hostingOf(row)

        const { id, name, checkout, harness, model, effort, permissionMode, lead, sideChat } =
          row.thread

        return {
          id,
          withDelivery: (deliver) =>
            runHostWork(id, "delivering", () => deliver).pipe(
              Effect.catchTag("ThreadNotFound", threadRemoved),
            ),
          ensureStarted: (client) =>
            Effect.gen(function* () {
              const [brief, skills] = yield* Effect.all(
                [row.forReview ? review.brief(id) : Effect.succeed(null), skillsOf(row.thread)],
                { concurrency: "unbounded" },
              )

              const { leftOut, fresh } = yield* boundHostCall(
                client.StartThread({
                  threadId: id,
                  harness,
                  folder: row.folder,
                  review: brief,
                  skills,
                  lead: lead !== null,
                  hasCheckout: checkout !== null,
                  sideChatOf: sideChat?.of ?? null,
                }),
                HOST_START_DEADLINE,
              )

              return {
                fresh,
                leftOut:
                  sideChat === null || leftOut === null
                    ? null
                    : yield* boundHostCall(transcripts.startedTurn(sideChat.of, leftOut)),
              }
            }),
          harness,
          settings: { model, effort, permissionMode },
          mandate:
            lead === null
              ? Effect.succeed(null)
              : leadNotes.text(id, MANDATE_NOTE).pipe(Effect.map((mandate) => ({ name, mandate }))),
          setUp: (turnId) =>
            checkout === null
              ? Effect.succeed(null)
              : runHostWork(id, "preparing", ({ folder }) =>
                  worktreeSetup.run(
                    { threadId: id, repository: checkout.repository, folder },
                    turnId,
                  ),
                ).pipe(Effect.catchTag("ThreadNotFound", threadRemoved)),
          prepareHost: prepareHostOf(id).pipe(Effect.catchTag("ThreadNotFound", threadRemoved)),
          connectedHost: hosting.connectedHost(row),
        }
      }

      const settling = yield* threadSettling({
        sql,
        lock: threadWriteLock,
        rows,
        settledByHand,
        keptGoing,
        find,
        hostingOf,
        threadOf,
        stored,
      })

      yield* turns.serve({
        claim: (threadId) =>
          find(threadId).pipe(
            Effect.map((row) => Option.some(threadOf(row))),
            Effect.catchTag("ThreadNotFound", () => Effect.succeedNone),
          ),
        lost: Stream.merge(yield* localPlacement.subscribeLost, yield* sandboxes.subscribeLost),
        restarted: Effect.all([sandboxes.resume, localPlacement.resume], {
          concurrency: "unbounded",
        }).pipe(
          Effect.map(([inSandboxes, onThisDevice]) => {
            const ids = active.map(({ thread: { id } }) => id)
            const keeps = (id: string) => inSandboxes.has(id) || onThisDevice.has(id)

            return { kept: ids.filter(keeps), gone: ids.filter((id) => !keeps(id)) }
          }),
        ),
      })

      const replaceRow = (replaced: ThreadRow) =>
        Effect.gen(function* () {
          yield* threadRowsLock.held

          yield* SubscriptionRef.update(rows, (current) =>
            current.map((row) => (row.thread.id === replaced.thread.id ? replaced : row)),
          )
        })

      const replace = (thread: Thread) =>
        Effect.gen(function* () {
          yield* threadRowsLock.held

          yield* SubscriptionRef.update(rows, (current) =>
            current.map((row) => (row.thread.id === thread.id ? { ...row, thread } : row)),
          )
        })

      const questions = leadQuestions({
        sql,
        lock: threadRowsLock,
        rows,
        find,
        findStartedBy,
        replace,
        stored,
      })

      const saveVisited = (threadId: string, visited: ReadonlyArray<string>) =>
        threadRowsLock.step({
          check: find(threadId),
          save: () =>
            sql`UPDATE thread SET ${sql.update({ visited_branches: JSON.stringify(visited) })} WHERE id = ${threadId}`.pipe(
              stored("save the branches a Thread visited"),
            ),
          apply: (found) => replaceRow({ ...found, visited }),
        })

      const followBranch = Effect.fn("Threads.followBranch")(function* (threadId: string) {
        const row = yield* find(threadId)

        const { checkout } = row.thread

        if (row.forReview || checkout === null || row.thread.sideChat !== null) return false

        const hosting = hostingOf(row)
        const host = yield* hosting.connectedHost(row)

        if (Option.isNone(host)) return false

        return yield* branchLock.exclusive(
          threadId,
          Effect.gen(function* () {
            const { branch, visited } = yield* boundHostCall(
              host.value.ReadBranch({ folder: row.folder }),
            ).pipe(Effect.mapError(asThreadError))

            const saved = yield* find(threadId)

            if (branch !== saved.thread.branch)
              yield* saveNaming(threadId, (naming) => ({ naming, change: { branch } }))

            if (!sameBranches(visited, saved.visited)) yield* saveVisited(threadId, visited)

            return true
          }),
        )
      })

      const starterGroup = (starterId: string | null, current: ReadonlyArray<ThreadRow>) => {
        const starter = current.find(({ thread }) => thread.id === starterId)?.thread

        return starter === undefined || !canShareGroup(starter, threadsIn(current))
          ? null
          : (starter.group ?? { id: newId("group"), name: starter.name })
      }

      const insert = Effect.fnUntraced(function* (
        placed: PlacedThread,
        purpose: Purpose,
        discard: Effect.Effect<void> = Effect.void,
      ) {
        const { id, place, checkout, startedBy } = placed.thread

        const purposed = Purpose.$match(purpose, {
          Work: ({ first, lead, naming }) => ({
            naming,
            startLead:
              lead === null
                ? Effect.void
                : sql`INSERT INTO lead ${sql.insert({ thread_id: id, ...lead })}`.pipe(
                    Effect.andThen(leadNotes.start(id, placed.thread.createdAt)),
                  ),
            columns: { review_brief: null, reviewed_revision: null },
            awaitSetup:
              checkout === null || inSandbox(place) || placed.thread.sideChat !== null
                ? Effect.void
                : sql`
                    INSERT INTO worktree_setup (thread_id)
                    SELECT ${id} FROM local_checkout
                    WHERE repository_key = ${repositoryKey(checkout.repository)}
                      AND setup_command IS NOT NULL
                  `,
            linked:
              first === null ? Effect.void : toDos.linkThread(id, mentionedToDoIds(first.message)),
            firstTurn: first,
          }),
          Review: ({ brief, reviewed, first }) => ({
            naming: Named.make({}),
            startLead: Effect.void,
            columns: reviewColumns(brief, reviewed),
            awaitSetup: Effect.void,
            linked: Effect.void,
            firstTurn: { ...first, context: AgentReviewTurn.make({}) },
          }),
        })

        const save = Effect.fnUntraced(function* (thread: Thread) {
          yield* annotateThread(thread)
          yield* sql`INSERT INTO thread ${sql.insert({
            id,
            name: thread.name,
            sandbox_provider: sandboxProviderOf(place),
            ...repositoryColumns(checkout?.repository ?? null),
            users_folder: thread.usersFolder === null ? 0 : 1,
            base_branch: checkout?.baseBranch ?? null,
            branch: thread.branch,
            harness: thread.harness,
            model: thread.model,
            effort: thread.effort,
            permission_mode: thread.permissionMode,
            local_skills: thread.localSkills ? 1 : 0,
            folder: placed.folder,
            created_at: DateTime.formatIso(thread.createdAt),
            kept_going_at: DateTime.formatIso(thread.createdAt),
            started_by: thread.startedBy,
            ...groupColumns(thread.group),
            side_chat_of: thread.sideChat?.of ?? null,
            branch_naming: encodeBranchNaming(purposed.naming),
            ...purposed.columns,
          })}`

          yield* purposed.startLead

          yield* purposed.linked

          if (thread.group !== null)
            yield* sql`UPDATE thread SET ${sql.update(groupColumns(thread.group))} WHERE id = ${startedBy}`

          yield* purposed.awaitSetup

          return thread
        }, stored("save a Thread"))

        let committed = false

        const publish = (thread: Thread) =>
          Effect.gen(function* () {
            committed = true
            yield* SubscriptionRef.update(rows, (current) => [
              { ...placed, thread, branchNaming: purposed.naming, visited: [] },
              ...(thread.group === null
                ? current
                : withGroup(current, (other) => other.id === startedBy, thread.group)),
            ])
            yield* setKeptGoing(id, thread.createdAt)
          })

        const operate = threadRowsLock.step({
          check: SubscriptionRef.get(rows).pipe(
            Effect.map((current) =>
              threadWith(placed.thread, { group: starterGroup(startedBy, current) }),
            ),
          ),
          save: (thread) =>
            threadRowsLock.held.pipe(
              Effect.andThen(
                transcripts.createThread(
                  id,
                  purposed.firstTurn === null ? null : { ...purposed.firstTurn, feedback: [] },
                  save(thread),
                  publish,
                ),
              ),
            ),
          apply: (_, saved) => Effect.succeed(saved),
        })

        const operation =
          startedBy !== null &&
          isStartedByLead(placed.thread, threadsIn(yield* SubscriptionRef.get(rows)))
            ? settling.whileLeadGoes(startedBy, operate)
            : operate

        return yield* operation.pipe(Effect.onError(() => (committed ? Effect.void : discard)))
      })

      const createForReview = Effect.fn("Threads.createForReview")(function* (
        input: NewReviewThread,
      ) {
        const { pullRequest, revision } = input

        const thread = new Thread({
          id: input.id,
          name: input.name,
          place: localPlace,
          checkout: {
            repository: new FollowedRepository({
              owner: pullRequest.owner,
              repo: pullRequest.repo,
            }),
            baseBranch: revision.base,
          },
          branch: null,
          harness: input.harness,
          model: input.model,
          effort: input.effort,
          permissionMode: null,
          localSkills: false,
          createdAt: yield* DateTime.now,
          sandbox: null,
          forReview: true,
        })

        return yield* insert(
          { thread, folder: input.checkout, forReview: true },
          Purpose.Review({
            brief: input.review,
            reviewed: { pullRequest, revision },
            first: { message: input.message, images: [] },
          }),
        )
      })

      const dropReviewCheckout = Effect.fn("Threads.dropReviewCheckout")(function* (
        threadId: string,
      ) {
        const row = yield* find(threadId)

        yield* turns.whileIdle(threadId, review.dropCheckout(row))
      })

      const createWith = Effect.fnUntraced(function* (
        input: ThreadSetup,
        permissionMode: PermissionMode,
        {
          first,
          name,
          lead,
          startedBy,
          about,
        }: {
          readonly first: FirstMessage | null
          readonly name: string | null
          readonly lead: Lead | null
          readonly startedBy: string | null
          readonly about: string
        },
      ) {
        const { checkout: from, harness, model, effort, place } = input
        const usersFolder = from !== null && isLocalFolder(from) ? from : null
        const checkout = from !== null && !isLocalFolder(from) ? from : null

        if (checkout !== null && !isBranchName(checkout.baseBranch))
          return yield* new ThreadError({
            message: `"${checkout.baseBranch}" isn't a branch name. Choose a base branch such as main.`,
          })

        const placement = yield* placementRunning(place, harness)

        const id = newId(about)
        const placeholder = placeholderBranch(id)

        const { folder, discard } = yield* placement.place(id, from, placeholder)

        const thread = new Thread({
          id,
          name: name ?? defaultName(from, placeholder),
          place,
          checkout,
          usersFolder,
          branch: checkout === null ? null : placeholder,
          harness,
          model,
          effort,
          permissionMode,
          localSkills: sendsLocalSkills(place, input.localSkills),
          createdAt: yield* DateTime.now,
          sandbox: null,
          lead,
          startedBy,
        })

        const naming =
          checkout === null && name !== null
            ? Named.make({})
            : Naming.make({
                placeholder: thread.branch,
                request: about,
                nameChosen: name !== null,
              })

        const created = yield* insert(
          { thread, folder, forReview: false },
          Purpose.Work({ first, lead, naming }),
          discard,
        )

        yield* branchNaming.name(thread.id)

        yield* activityLog.record(
          ThreadStarted.make({
            threadId: thread.id,
            name: thread.name,
            repository: workplaceOf(thread),
            machine: place._tag,
            harness: thread.harness,
            message: about,
          }),
        )

        return yield* withSandbox(created)
      })

      const create = Effect.fn("Threads.create")(function* (input: NewThread) {
        return yield* createWith(
          input,
          startingPermissionMode(input.place, input.harness, input.permissionMode),
          {
            first: { ...input, context: null },
            name: null,
            lead: null,
            startedBy: null,
            about: plainMessage(input.message),
          },
        )
      })

      const createLead = Effect.fn("Threads.createLead")(function* (input: NewLead) {
        return yield* createWith(
          input,
          startingPermissionMode(input.place, input.harness, input.permissionMode),
          {
            first: null,
            name: input.name,
            lead: input.lead,
            startedBy: null,
            about: input.name,
          },
        )
      })

      const createFrom = Effect.fn("Threads.createFrom")(function* (
        source: AgentSender,
        input: Omit<NewThread, "permissionMode"> & { readonly checkout: ThreadStart },
        name?: string,
      ) {
        const sender = "name" in source ? source : (yield* find(source.threadId)).thread
        const parent = isThread(sender) ? sender : null

        const reach = parent === null ? null : reachOver(parent, input)
        const permissionMode = startingPermissionMode(input.place, input.harness, reach)

        if (parent !== null)
          yield* refuseReach(
            { place: parent.place, permissionMode: reach },
            { place: input.place, permissionMode },
            {
              leavesSandbox:
                "A Thread in a Sandbox can only create Threads in a Sandbox. Ask the user to start one on this device.",
              asksLess:
                "Only a Thread on auto or bypass can create one in a Sandbox, since agents there never ask the user. Create it on this device instead, or ask the user to.",
            },
          )

        const context =
          parent === null || parent.lead === null
            ? messageFrom(sender)
            : StartedByLead.make({
                lead: parent.name,
                rules: yield* leadNotes.text(parent.id, RULES_NOTE),
              })

        const first = writtenByAgent(input, context)

        return yield* createWith(input, permissionMode, {
          first,
          name: name ?? null,
          lead: null,
          startedBy: parent?.id ?? null,
          about: first.message,
        })
      })

      const starterOf = ({ startedBy }: Thread) =>
        startedBy === null
          ? Effect.succeed(undefined)
          : rowFor(startedBy).pipe(Effect.map((row) => row?.thread))

      const settingsToCopy = Effect.fnUntraced(function* (thread: Thread) {
        const copied = yield* transcripts.lastSession(thread.id)

        if (copied !== null && copied.harness !== thread.harness)
          return {
            ...copied,
            effort: null,
            permissionMode: carriedMode(thread, copied.harness, yield* starterOf(thread)),
          }

        const { harness, model, effort, permissionMode } = thread

        return { harness, model, effort, permissionMode }
      })

      const keepWithCopiedSession = Effect.fnUntraced(function* ({ thread }: ThreadRow) {
        if (thread.sideChat === null || thread.sideChat.used) return

        const settings = yield* settingsToCopy((yield* find(thread.sideChat.of)).thread)

        if (settings.harness !== thread.harness)
          yield* update(thread.id, (current) => ({
            ...settings,
            permissionMode: carriedMode(current, settings.harness, undefined),
          }))
      })

      const openSideChat = Effect.fn("Threads.openSideChat")((threadId: string) =>
        threadWriteLock.exclusive(
          threadId,
          Effect.gen(function* () {
            const { thread, folder, forReview } = yield* find(threadId)

            if (thread.sideChat !== null || forReview)
              return yield* new ThreadError({ message: "This Thread can't have a side chat." })

            if (inSandbox(thread.place))
              return yield* new ThreadError({
                message: "Side chats aren't available for a Thread in a Sandbox.",
              })

            const unused = (yield* sideChatsOf(threadId)).find(
              (row) => row.thread.sideChat?.used === false,
            )

            const settings = yield* settingsToCopy(thread)

            if (unused !== undefined) return yield* update(unused.thread.id, () => settings)

            const finished = yield* sql`
              SELECT 1 FROM thread_turn WHERE thread_id = ${threadId} AND ended IS NOT NULL LIMIT 1
            `.pipe(stored("read a Thread's Turns"))

            if (finished.length === 0)
              return yield* new ThreadError({
                message:
                  "A side chat starts from the Thread's finished Turns, and it has none yet.",
              })

            return yield* insert(
              {
                thread: threadWith(thread, {
                  id: newId("side-chat"),
                  name: "Side chat",
                  ...settings,
                  branch: null,
                  createdAt: yield* DateTime.now,
                  lead: null,
                  startedBy: null,
                  question: null,
                  sideChat: { of: threadId, used: false },
                }),
                folder,
                forReview: false,
              },
              Purpose.Work({ first: null, lead: null, naming: Named.make({}) }),
            )
          }),
        ),
      )

      const markSideChatUsed = Effect.fnUntraced(
        function* (threadId: string, message: string) {
          const { sideChat } = (yield* find(threadId)).thread

          if (sideChat === null || sideChat.used) return

          const naming =
            message.trim() === ""
              ? Named.make({})
              : Naming.make({ placeholder: null, request: plainMessage(message) })

          yield* threadRowsLock.step({
            check: find(threadId),
            save: () => Effect.void,
            apply: ({ thread }) =>
              replace(threadWith(thread, { sideChat: { ...sideChat, used: true } })),
          })
          yield* saveNaming(threadId, () => ({ naming, change: {} }))
          yield* branchNaming.name(threadId)
        },
        Effect.catch((cause) => warn("Couldn't name a side chat", cause)),
      )

      const findWritable = (threadId: string) =>
        find(threadId).pipe(Effect.tap(() => sandboxes.refuseIfGone(threadId)))

      const reply = Effect.fn("Threads.reply")(function* (
        { threadId, messageId, message, images, feedback }: typeof SendThreadMessage.Type,
        context: typeof DecisionAnswered.Type | null,
      ) {
        const check = Effect.gen(function* () {
          const receipts =
            yield* sql`SELECT 1 FROM thread_receipt WHERE thread_id = ${threadId} AND message_id = ${messageId}`.pipe(
              stored("check a message receipt"),
            )

          if (receipts.length > 0) return yield* new AlreadyAccepted()

          return yield* findWritable(threadId)
        })

        yield* writeTo(threadId, check, (row) =>
          keepWithCopiedSession(row).pipe(
            Effect.andThen(
              turns.send(
                threadId,
                { message, images, context },
                notes.take(threadNotes(threadId), feedback),
                messageId,
              ),
            ),
            Effect.tap(() => markSideChatUsed(threadId, message)),
          ),
        ).pipe(Effect.catchTag("AlreadyAccepted", () => Effect.void))
      })

      const answerLeadQuestion = Effect.fn("Threads.answerLeadQuestion")(function* ({
        threadId,
        askedAt,
        messageId,
        message,
        answer,
      }: typeof AnswerLeadQuestionInput.Type) {
        const { lead, startedBy, question } = (yield* find(threadId)).thread
        const asker = lead === null ? startedBy : threadId

        if (asker === null) return yield* new ThreadNotFound({ threadId })

        if (question !== null && !DateTime.Equivalence(question.askedAt, askedAt))
          return yield* new ThreadError({
            message: "The questions changed before your answer arrived. Look at them again.",
          })

        yield* reply(
          { threadId: asker, messageId, message, images: [], feedback: [] },
          question === null
            ? null
            : DecisionAnswered.make({
                asked: decisionSummary({ questions: question.decision.questions }),
                isPlan: question.planDoc !== undefined,
                ...(answer !== undefined && { answer }),
              }),
        )

        return yield* question === null
          ? Effect.void
          : questions.withdraw(threadId, question).pipe(
              Effect.flatMap((withdrawn) =>
                withdrawn && question.planDoc !== undefined
                  ? settling.settle(threadId, () => Effect.succeed(false))
                  : Effect.void,
              ),
              Effect.catch((cause) =>
                warn("Couldn't take back an answered question or settle its plan's Thread", cause),
              ),
            )
      })

      const refuseSettledLead = (threadId: string) =>
        settling.isSettledLead(threadId).pipe(
          Effect.filterOrFail(
            (isSettled) => !isSettled,
            () =>
              new ThreadError({
                message: "The user settled that Lead, so only they can bring it back.",
              }),
          ),
        )

      const sendFrom = Effect.fn("Threads.sendFrom")(function* (
        source: AgentSender,
        threadId: string,
        input: SentMessage,
      ) {
        const sender = "name" in source ? source : (yield* find(source.threadId)).thread

        const deliver = () => turns.send(threadId, writtenByAgent(input, messageFrom(sender)))

        const sendToGoing = writeTo(
          threadId,
          refuseSettledLead(threadId).pipe(Effect.andThen(findWritable(threadId))),
          deliver,
        )

        if (!isThread(sender))
          return yield* sender.outside
            ? sendToGoing
            : writeTo(threadId, findWritable(threadId), deliver)

        if (sender.id === threadId)
          return yield* new ThreadError({
            message: "A Thread can't send a message to itself.",
          })

        const { thread: target } = yield* find(threadId)

        yield* refuseMessage(sender, target)

        if (target.startedBy === sender.id && sender.lead !== null)
          return yield* settling.whileLeadGoes(sender.id, sendToGoing)

        // WARNING: Don't hold the sender's lock here. Two Leads that message each other would deadlock.
        yield* settling.refuseFromSettledLead(sender.id)

        return yield* sendToGoing
      })

      const settle = Effect.fnUntraced(function* (
        threadId: string,
        isSettled: (startedId: string) => Effect.Effect<boolean>,
      ) {
        yield* settling.settle(threadId, isSettled)

        const { lead, question } = (yield* find(threadId)).thread

        if (question !== null && lead === null) yield* questions.withdraw(threadId, question)
      })

      const settleFrom = Effect.fnUntraced(function* (lead: Thread, threadId: string) {
        yield* findStartedBy(
          lead,
          threadId,
          "You didn't start that Thread, so you can't settle it. Only the user, or the Lead that started it, can.",
        )

        yield* settle(threadId, () => Effect.succeed(false))
      })

      const steer = Effect.fn("Threads.steer")(function* (threadId: string, input: MessageInput) {
        yield* writeTo(threadId, findWritable(threadId), (row) =>
          keepWithCopiedSession(row).pipe(
            Effect.andThen(turns.steer(threadOf(row), { ...input, context: null })),
            Effect.tap(() => markSideChatUsed(threadId, input.message)),
          ),
        )
      })

      const steerFrom = Effect.fn("Threads.steerFrom")(function* (
        lead: Thread,
        threadId: string,
        input: SentMessage,
      ) {
        const { thread: target } = yield* findStartedBy(
          lead,
          threadId,
          "You didn't start that Thread, so you can't steer it. Send the message without steer, or ask the user to steer it.",
        )

        yield* refuseMessage(lead, target)

        return yield* settling.whileLeadGoes(
          lead.id,
          writeTo(threadId, findWritable(threadId), (row) =>
            turns.steer(threadOf(row), writtenByAgent(input, messageFrom(lead))),
          ),
        )
      })

      const bringBack = Effect.fn("Threads.bringBack")(function* (threadId: string) {
        yield* writeTo(threadId, find(threadId), () => Effect.void)
      })

      const sendQueued = Effect.fn("Threads.sendQueued")(function* (
        threadId: string,
        queuedId: string,
      ) {
        yield* writeTo(threadId, findWritable(threadId), (row) =>
          turns.sendQueued(threadOf(row), queuedId),
        )
      })

      const stop = Effect.fn("Threads.stop")(function* (threadId: string) {
        yield* turns.stop(threadOf(yield* find(threadId)))
      })

      const stopFrom = Effect.fn("Threads.stopFrom")(function* (lead: Thread, threadId: string) {
        const target = yield* findStartedBy(
          lead,
          threadId,
          "You didn't start that Thread, so you can't stop it. Only the user, or the Lead that started it, can.",
        )

        const stopped = yield* turns.stopAndWait(threadOf(target))

        return { stopped, ...(yield* transcripts.cancelQueuedFrom(threadId, lead.id)) }
      })

      const stopBackgroundTask = Effect.fn("Threads.stopBackgroundTask")(function* (
        threadId: string,
        taskId: string,
      ) {
        yield* turns.stopBackgroundTask(threadOf(yield* find(threadId)), taskId)
      })

      const unsent = Effect.fn("Threads.unsent")(function* (threadId: string) {
        yield* find(threadId)

        return yield* turns.unsent(threadId)
      })

      const saveUnsent = Effect.fn("Threads.saveUnsent")(function* (
        threadId: string,
        unsentMessage: SentMessage,
      ) {
        yield* find(threadId)
        yield* turns.saveUnsent(threadId, unsentMessage)
      })

      const changes = Effect.fn("Threads.changes")(function* (threadId: string) {
        const row = yield* find(threadId)
        const { checkout } = row.thread

        if (checkout === null) return changesOf([])

        const hosting = hostingOf(row)

        const host = yield* hosting.hostIfPrepared(row)

        if (Option.isNone(host)) return changesOf([])

        const baseRef = yield* hosting.baseRef(checkout)

        return yield* host.value
          .GetChanges({ folder: row.folder, baseRef })
          .pipe(Effect.mapError(asThreadError), Effect.map(changesOf))
      })

      const onHost = Effect.fnUntraced(function* <A, E>(
        threadId: string,
        call: (host: HostClient, row: PlacedThread) => Effect.Effect<A, HostCallError>,
        absent: Effect.Effect<A, E>,
      ) {
        const row = yield* find(threadId)
        const host = yield* hostingOf(row).hostIfPrepared(row)

        if (Option.isNone(host)) return yield* absent

        return yield* call(host.value, row).pipe(Effect.mapError(asThreadError))
      })

      const listedByHost = <A>(
        threadId: string,
        list: (
          host: HostClient,
          row: PlacedThread,
        ) => Effect.Effect<ReadonlyArray<A>, HostCallError>,
      ) => onHost(threadId, list, Effect.succeed<ReadonlyArray<A>>([]))

      const commands = (threadId: string) =>
        listedByHost(threadId, (host, row) =>
          skillsOf(row.thread).pipe(
            Effect.flatMap((skills) =>
              host.ListCommands({
                harness: row.thread.harness,
                folder: row.folder,
                skills,
                threadId: row.thread.id,
              }),
            ),
          ),
        ).pipe(Effect.withSpan("Threads.commands"))

      const searchBranch = yield* cachedFileSearch(
        ({ place, from }: { place: ThreadPlace; from: ThreadStart }) =>
          placementFor(place).files(from),
      )

      const searchFiles = (threadId: string, query: string) =>
        listedByHost(threadId, (host, { folder }) => host.SearchFiles({ folder, query })).pipe(
          Effect.withSpan("Threads.searchFiles"),
        )

      const placedFiles = (threadId: string, paths: ReadonlyArray<string>) =>
        listedByHost(threadId, (host, row) => host.PlacedFiles({ folder: row.folder, paths })).pipe(
          Effect.withSpan("Threads.placedFiles"),
        )

      const existingFiles = (threadId: string, paths: ReadonlyArray<string>) =>
        listedByHost(threadId, (host, row) =>
          host.ExistingFiles({ folder: row.folder, paths }),
        ).pipe(Effect.withSpan("Threads.existingFiles"))

      const folderNotReady = new ThreadError({
        message: "This Thread's folder isn't ready yet. Try again once it's up.",
      })

      const file = (threadId: string, path: string) =>
        onHost(
          threadId,
          (host, row) => host.ReadFile({ folder: row.folder, path }),
          folderNotReady,
        ).pipe(Effect.withSpan("Threads.file"))

      const filePart = (threadId: string, path: string, start: number, end: number) =>
        onHost(
          threadId,
          (host, row) => host.ReadFilePart({ folder: row.folder, path, start, end }),
          folderNotReady,
        ).pipe(Effect.withSpan("Threads.filePart"))

      const locateFile = Effect.fn("Threads.locateFile")(function* (
        threadId: string,
        path: string,
      ) {
        const { thread, folder } = yield* find(threadId)

        if (inSandbox(thread.place))
          return yield* new ThreadError({
            message: "This file is in a Sandbox, not on this device.",
          })

        const [placed] = yield* placedFiles(threadId, [path])

        if (placed?.found !== true)
          return yield* new ThreadError({
            message: `Couldn't find ${path} in the Thread's folder.`,
          })

        return resolve(folder, placed.path)
      })

      const placeOf = (threadId: string): Effect.Effect<ThreadPlace, ThreadNotFound> =>
        find(threadId).pipe(Effect.map(({ thread }) => thread.place))

      const update = Effect.fn("Threads.update")(function* (
        threadId: string,
        changeTo: (
          thread: Thread,
        ) => Partial<Pick<Thread, "harness" | "model" | "effort" | "permissionMode">>,
        saveWith: (save: Effect.Effect<void, ThreadError>) => Effect.Effect<void, ThreadError> = (
          save,
        ) => save,
      ) {
        const saved = yield* threadRowsLock.step({
          check: find(threadId).pipe(
            Effect.map(({ thread }) => threadWith(thread, changeTo(thread))),
          ),
          save: (next) =>
            sql`
              UPDATE thread SET harness = ${next.harness}, model = ${next.model}, effort = ${next.effort},
                permission_mode = ${next.permissionMode}
              WHERE id = ${threadId}
            `.pipe(stored("save a Thread's settings"), Effect.asVoid, saveWith),
          apply: (next) => replace(next).pipe(Effect.as(next)),
        })

        return yield* withSandbox(saved)
      })

      const modelsToSwitchTo = Effect.fnUntraced(function* (
        { thread, forReview }: ThreadRow,
        harness: AgentHarness,
      ) {
        if (inSandbox(thread.place))
          return yield* new ThreadError({
            message: "A Thread in a Sandbox stays on the Agent harness it started with.",
          })

        if (thread.sideChat !== null || forReview)
          return yield* new ThreadError({
            message: "This Thread can't switch to another Agent harness.",
          })

        return yield* usableModels(placementFor(thread.place), harness)
      })

      const switchHarness = Effect.fnUntraced(function* (
        thread: Thread,
        choice: ThreadModelChoice,
        saveWith?: Parameters<typeof update>[2],
      ) {
        const starter = yield* starterOf(thread)

        return yield* update(
          thread.id,
          (current) =>
            choice.harness === current.harness
              ? choice
              : { ...choice, permissionMode: carriedMode(current, choice.harness, starter) },
          saveWith,
        )
      })

      const handOff = Effect.fn("Threads.handOff")(function* (
        threadId: string,
        turnId: string | null,
        { harness, model, effort }: ThreadModelChoice,
        input: SentMessage,
      ) {
        const row = yield* find(threadId)
        const running = yield* transcripts.runningSession(threadId)

        if (running === null || turnId === null) return yield* onlyDuringItsTurn()

        if (harness === running.harness)
          return yield* new ThreadError({
            message: `You already run on ${harnessDefinitions[harness].name}. The user can change the model and Effort in the Thread.`,
          })

        const models = yield* modelsToSwitchTo(row, harness)
        const choice = { harness, model: yield* checkOffered(models, { model, effort }), effort }

        yield* settling.refuseFromSettledLead(threadId)

        return yield* writeTo(threadId, findWritable(threadId), () =>
          Effect.asVoid(
            switchHarness(row.thread, choice, (save) =>
              transcripts.queueHandoff(
                threadId,
                turnId,
                writtenByAgent(input, messageFromEarlierAgent(threadId, running.harness)),
                save,
              ),
            ),
          ),
        )
      })

      const changeModel = Effect.fn("Threads.changeModel")(function* (
        threadId: string,
        choice: ThreadModelChoice,
      ) {
        const row = yield* find(threadId)

        if (choice.harness !== row.thread.harness) yield* modelsToSwitchTo(row, choice.harness)

        return yield* switchHarness(row.thread, choice)
      })

      const readImages = Effect.fn("Threads.readImages")(function* (
        threadId: string,
        paths: ReadonlyArray<string>,
      ) {
        const { thread } = yield* find(threadId)

        yield* refuseReach(
          thread,
          { place: localPlace, permissionMode: "auto" },
          {
            leavesSandbox:
              "A Thread in a Sandbox can't attach images: their paths would name files on the user's device. Send the message without images.",
            asksLess:
              "Only a Thread on auto or bypass can attach images, since Glass reads the files without asking the user. Send the message without images.",
          },
        )

        return yield* readImageFiles(paths).pipe(Effect.provideService(FileSystem.FileSystem, fs))
      })

      const findLead = Effect.fnUntraced(function* (threadId: string) {
        const row = yield* find(threadId)

        if (row.thread.lead === null)
          return yield* new ThreadError({ message: "This Thread isn't a Lead." })

        return row.thread
      })

      const leadOf = Effect.fnUntraced(
        function* (threadId: string) {
          const { thread } = yield* find(threadId)

          const lead = thread.lead === null ? yield* findLead(thread.startedBy ?? threadId) : thread

          return lead.id
        },
        (found) => Effect.option(found),
      )

      const changeLead = Effect.fn("Threads.changeLead")(function* (
        threadId: string,
        change: LeadChange,
      ) {
        const saved = yield* threadRowsLock.step({
          check: findLead(threadId).pipe(
            Effect.map((found) =>
              threadWith(found, { lead: found.lead && { ...found.lead, ...change } }),
            ),
          ),
          save: (next) =>
            sql`
              UPDATE lead SET mark = coalesce(${change.mark ?? null}, mark),
                color = coalesce(${change.color ?? null}, color)
              WHERE thread_id = ${next.id}
            `.pipe(stored("save a Lead")),
          apply: (next) => replace(next).pipe(Effect.as(next)),
        })

        return yield* withSandbox(saved)
      })

      const changePermissionMode = Effect.fn("Threads.changePermissionMode")(function* (
        threadId: string,
        permissionMode: PermissionMode,
      ) {
        const { thread } = yield* find(threadId)

        if (thread.permissionMode === null || !asksPermission(thread.place))
          return yield* new ThreadError({
            message: "This Thread never asks, so it has no Permission mode to change.",
          })

        const { name, permissionModes } = harnessDefinitions[thread.harness]

        if (!permissionModes.includes(permissionMode))
          return yield* new ThreadError({ message: `${name} doesn't offer that Permission mode.` })

        return yield* update(threadId, () => ({ permissionMode }))
      })

      const answer = Effect.fn("Threads.answer")(function* (
        threadId: string,
        requestId: string,
        given: RequestAnswer,
      ) {
        const asked = yield* transcripts.waitingRequest(threadId, requestId)

        if (asked !== undefined && isAsync(asked))
          return yield* writeTo(threadId, findWritable(threadId), (row) =>
            turns.answer(threadOf(row), requestId, given),
          )

        return yield* turns.answer(threadOf(yield* find(threadId)), requestId, given)
      })

      const dismissQuestion = Effect.fn("Threads.dismissQuestion")(function* (
        threadId: string,
        requestId: string,
      ) {
        yield* find(threadId)
        yield* transcripts.dismissQuestion(threadId, requestId)
      })

      const answerFrom = Effect.fn("Threads.answerFrom")(function* (
        lead: Thread,
        threadId: string,
        requestId: string,
        answers: ReadonlyArray<QuestionReply>,
      ) {
        const target = yield* findStartedBy(
          lead,
          threadId,
          "You didn't start that Thread, so you can't answer its Question. Only the user, or the Lead that started it, can.",
        )

        yield* refuseMessage(lead, target.thread)

        const part = yield* transcripts.waitingRequest(threadId, requestId)

        if (part === undefined) return yield* new RequestNotWaiting()

        if (Predicate.isTagged(part, "PermissionRequest"))
          return yield* new ThreadError({
            message:
              "That's a Permission request, and only the user allows or denies those, in the Thread. Leave it to them.",
          })

        const given = LeadAnswer.make({ answers, lead: lead.name })

        if (answerRequest(part, given) === undefined)
          return yield* new ThreadError({
            message:
              "That answer doesn't fit the Question. Give one reply per question, in order, each either the labels you chose from its options (one, unless it allows several) or your own words where it allows them, not both.",
          })

        return yield* isAsync(part)
          ? settling.whileLeadGoes(
              lead.id,
              writeTo(threadId, findWritable(threadId), (row) =>
                turns.answer(threadOf(row), requestId, given),
              ),
            )
          : turns.answer(threadOf(target), requestId, given)
      })

      const keptBecause = Effect.fn("Threads.keptBecause")(function* (
        threadId: string,
        beforeRemoval = false,
      ) {
        const row = yield* find(threadId)

        if ((yield* sandboxes.status(threadId))?.reach === "unreachable")
          return Option.some("unchecked" as const)

        return yield* Effect.gen(function* () {
          const hosting = hostingOf(row)
          const prepared = yield* hosting.hostIfPrepared(row)

          if (Option.isNone(prepared)) {
            if (beforeRemoval) yield* stopOnHost(hosting, row)

            return false
          }

          const host = prepared.value

          if (beforeRemoval) yield* host.StopThread({ threadId })

          if (row.thread.checkout === null) return false

          return yield* host.HasUncommittedChanges({ folder: row.folder })
        }).pipe(
          Effect.timeout("10 seconds"),
          Effect.map((some) => (some ? Option.some("uncommittedChanges" as const) : Option.none())),
          Effect.catchCause((cause) =>
            warn("Couldn't check a Thread for uncommitted work", cause).pipe(
              Effect.as(Option.some("unchecked" as const)),
            ),
          ),
        )
      })

      const removals = yield* threadRemovals({
        sql,
        lock: threadRowsLock,
        rows,
        saved: removing,
        cancelPreparation: (id) =>
          RcMap.getOption(deliveries, id).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.void,
                onSome: ({ preparing }) => FiberSet.clear(preparing),
              }),
            ),
            Effect.scoped,
          ),
        find,
        hostingOf,
        stored,
      })

      const beginRemoval = <A, E>(threadId: string, effect: Effect.Effect<A, E>) =>
        threadWriteLock.exclusive(
          threadId,
          RcMap.get(deliveries, threadId).pipe(
            Effect.flatMap(({ delivering }) => boundHostCall(FiberSet.awaitEmpty(delivering))),
            Effect.andThen(effect),
            Effect.scoped,
          ),
        )

      const beginWithSideChats = Effect.fnUntraced(function* (threadId: string, stopped: boolean) {
        yield* removals.removeSideChats(threadId, (id) =>
          beginRemoval(id, removals.begin(id, false)),
        )

        return yield* removals.begin(threadId, stopped)
      })

      const remove = Effect.fn("Threads.remove")(function* (threadId: string) {
        const job = yield* beginRemoval(threadId, beginWithSideChats(threadId, false))
        yield* Fiber.join(job)
      })

      const removeIf = Effect.fn("Threads.removeIf")(function* (
        threadId: string,
        stillWanted: Effect.Effect<boolean>,
        discardUncommitted: boolean,
      ) {
        const begun = yield* beginRemoval(
          threadId,
          Effect.gen(function* () {
            if (!(yield* stillWanted)) return "unwanted" as const

            if (!discardUncommitted) {
              const reason = yield* keptBecause(threadId, true)

              if (Option.isSome(reason)) return reason.value
            }

            return yield* beginWithSideChats(threadId, !discardUncommitted)
          }),
        )

        if (Predicate.isString(begun)) return begun

        yield* Fiber.join(begun)

        return "removed" as const
      })

      const closeSideChat = Effect.fn("Threads.closeSideChat")(function* (threadId: string) {
        const { sideChat } = (yield* find(threadId)).thread

        if (sideChat === null) yield* new ThreadError({ message: "This isn't a side chat." })

        const unused = sql`SELECT 1 FROM thread_turn WHERE thread_id = ${threadId} LIMIT 1`.pipe(
          Effect.map((found) => found.length === 0),
          Effect.catch((cause) =>
            warn("Couldn't check a side chat for messages", cause).pipe(Effect.as(false)),
          ),
        )

        yield* removeIf(threadId, unused, true)
      })

      const rowChanges = SubscriptionRef.changes(rows)

      const placed = Stream.zipLatest(rowChanges, sandboxes.statuses).pipe(
        Stream.map(([current, statuses]) =>
          current.map((row) => {
            const sandbox = statuses.get(row.thread.id) ?? null

            return sandbox === row.thread.sandbox
              ? row
              : { ...row, thread: threadWith(row.thread, { sandbox }) }
          }),
        ),
      )

      yield* removals.resume
      yield* settling.stopPutAwayWork.pipe(Effect.forkIn(scope))
      yield* Effect.forEach(
        active.flatMap(({ thread, branchNaming: state }) =>
          Predicate.isTagged(state, "Named") ? [] : [thread.id],
        ),
        branchNaming.name,
        { concurrency: NAMES_AT_ONCE, discard: true },
      )

      return Threads.of({
        keptGoing: SubscriptionRef.changes(keptGoing),
        bringBack,
        settledByHand: SubscriptionRef.changes(settledByHand),
        settlementHistory: Effect.fnUntraced(function* (threadId) {
          const row = yield* rowFor(threadId)

          if (row === undefined) return undefined

          return {
            thread: row.thread,
            keptGoing: (yield* SubscriptionRef.get(keptGoing)).get(threadId),
            settledByHand: (yield* SubscriptionRef.get(settledByHand)).get(threadId),
            sideChats: (yield* sideChatsOf(threadId)).map(({ thread }) => thread.id),
          }
        }),
        settle,
        settleFrom,
        isSettledLead: settling.isSettledLead,
        saveFor: (threadId, { check, save }) =>
          threadWriteLock.step(threadId, {
            check: find(threadId).pipe(
              Effect.catchTag("ThreadNotFound", threadRemoved),
              Effect.andThen(check),
            ),
            save: () => save,
            apply: () => Effect.void,
          }),
        watch: () => placed.pipe(Stream.map((current) => current.map(({ thread }) => thread))),
        visitedBranches: () =>
          rowChanges.pipe(
            Stream.map(
              (current) => new Map(current.map(({ thread, visited }) => [thread.id, visited])),
            ),
            Stream.changesWith(sameVisited),
          ),
        transcript: (threadId) =>
          Stream.unwrap(find(threadId).pipe(Effect.as(transcripts.watch(threadId)))),
        readTranscript: (threadId, latest, before) =>
          find(threadId).pipe(Effect.andThen(transcripts.read(threadId, latest, before))),
        loadEarlierTurns: (threadId, before) =>
          find(threadId).pipe(Effect.andThen(transcripts.loadEarlier(threadId, before))),
        harnesses: (place) => placementFor(place).harnesses,
        refreshHarness: (harness, place) => placementFor(place).refreshHarness(harness),
        models: (harness, place) => usableModels(placementFor(place), harness),
        newThreadCommands: (harness, place, repository, picked) =>
          placementRunning(place, harness).pipe(
            Effect.flatMap((placement) =>
              sentSkills(harness, sendsLocalSkills(place, picked)).pipe(
                Effect.catch((cause) =>
                  warn(
                    "Couldn't read the skills a new Thread's commands would include",
                    cause,
                  ).pipe(Effect.as([])),
                ),
                Effect.flatMap((skills) => placement.commands(harness, repository, skills)),
              ),
            ),
          ),
        newThreadDefaultBranch: (place, repository) =>
          placementFor(place).defaultBranch(repository),
        newThreadBranches: (place, repository) => placementFor(place).branches(repository),
        commands,
        searchNewThreadFiles: (place, from, query) => searchBranch({ place, from }, query),
        searchFiles,
        placedFiles,
        existingFiles,
        locateFile,
        file,
        filePart,
        placeOf,
        create,
        createLead,
        openSideChat,
        closeSideChat,
        createFrom,
        findLead,
        readImages,
        startedBy: (threadId) =>
          rowFor(threadId).pipe(Effect.map((row) => row?.thread.startedBy ?? null)),
        workThreadOf: (threadId) =>
          rowFor(threadId).pipe(Effect.map((row) => row?.thread.sideChat?.of ?? threadId)),
        leadOf,
        changeLead,
        rename,
        setGroup,
        ungroup,
        renameGroup,
        createForReview,
        reviewThreads: SubscriptionRef.get(rows).pipe(
          Effect.map((current) =>
            current.flatMap(({ thread, folder, forReview }) =>
              forReview ? [{ id: thread.id, folder }] : [],
            ),
          ),
        ),
        dropReviewCheckout,
        reply: (input) => reply(input, null),
        answerLeadQuestion,
        ask: questions.ask,
        presentPlan: questions.presentPlan,
        sendFrom,
        answerFrom,
        dismissQuestion,
        changes,
        feedbackNotes: (threadId) =>
          find(threadId).pipe(Effect.andThen(notes.list(threadNotes(threadId)))),
        saveFeedbackNote: (threadId, note) =>
          find(threadId).pipe(Effect.andThen(notes.save(threadNotes(threadId), note))),
        removeFeedbackNote: (threadId, noteId) =>
          find(threadId).pipe(Effect.andThen(notes.remove(threadNotes(threadId), noteId))),
        steer,
        steerFrom,
        cancelQueued: (threadId, queuedId) =>
          find(threadId).pipe(
            Effect.andThen(
              transcripts.cancelQueued(threadId, queuedId, (feedback) =>
                notes.restore(threadNotes(threadId), feedback),
              ),
            ),
            Effect.andThen(notes.list(threadNotes(threadId))),
          ),
        sendQueued,
        stop,
        stopFrom,
        stopBackgroundTask,
        reachSandbox: (threadId) => prepareHostOf(threadId).pipe(Effect.asVoid),
        unsent,
        saveUnsent,
        newThreadUnsent: turns.unsent(NEW_THREAD_UNSENT),
        saveNewThreadUnsent: (unsentMessage) => turns.saveUnsent(NEW_THREAD_UNSENT, unsentMessage),
        watchWaiting: () =>
          Stream.zipLatest(placed, transcripts.waiting).pipe(
            Stream.map(([current, waiting]) =>
              current.flatMap(({ thread }) => {
                const requests = waiting.get(thread.id)

                return requests === undefined ? [] : [{ thread, requests }]
              }),
            ),
          ),
        watchThreadCleanup: removals.watchCleanup,
        confirmThreadCleanup: removals.cleaned,
        watchFailedRemovals: removals.watchFailed,
        markTurnSeen: transcripts.markSeen,
        markTurnUnseen: transcripts.markUnseen,
        followBranch,
        whenIdle: turns.whenIdle,
        handOff,
        changeModel,
        changePermissionMode,
        answer,
        keptBecause,
        remove,
        removeIf,
      })
    }),
  )
}
