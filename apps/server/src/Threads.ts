import {
  AgentMessage,
  isPeerMessage,
  type Swarm,
  type SwarmMember,
  type SwarmPost,
  type SwarmReceipt,
  AgentReviewTurn,
  LeadAnswer,
  answerRequest,
  type QuestionReply,
  Thread,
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
  type ChosenSkills,
  type LocalSkillsError,
  type SkillPackError,
  type ConnectionError,
  ThreadNotFound,
  type ThreadPlace,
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
  type InvalidLocalCheckout,
  type Lead,
  MANDATE_NOTE,
  RULES_NOTE,
  type MessageDelivery,
  type MessageInput,
  type ModelChoice,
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
  mentionedToDoIds,
  type Transcript,
  type TranscriptUpdate,
  type TurnEnd,
  type SentMessage,
  type SteerDelivery,
  StartedByLead,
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
  Stream,
  Struct,
  SubscriptionRef,
  RcMap,
} from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { cachedFileSearch } from "./fileSearch"
import { changesId } from "./Changes"
import { boundHostCall, HOST_START_DEADLINE } from "./hostControl"
import type { CanceledFrom } from "./threadState"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"
import { SwarmStore, memberOf, swarmBranch, swarmWork } from "./SwarmStore"
import { SwarmConversation } from "./SwarmConversation"
import { offeredModel } from "./threadModels"
import { Checkouts } from "./Checkouts"
import { ActivityLog } from "./ActivityLog"
import { firstFreeBranch, placeholderBranch } from "./ThreadNames"
import {
  type BranchChange,
  type BranchNaming,
  encodeBranchNaming,
  Named,
  Naming,
  threadBranchNaming,
} from "./threadBranchNaming"
import {
  branchesHeldBesides,
  threadWith,
  decodeStored,
  sandboxProviderOf,
  toRow,
  type ThreadRow,
} from "./threadRows"
import { threadRemovals } from "./threadRemoval"
import { shownEnd } from "./threadStanding"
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
import { Subscriptions } from "./Subscriptions"
import { LocalPlacement } from "./LocalPlacement"
import { NewId } from "./NewId"
import { ReviewBrief, type SkillSource, ThreadHead } from "./agentHost/protocol"
import { LocalSkills } from "./LocalSkills"
import { SkillPacks } from "./SkillPacks"
import { skillsToSend } from "./skillCommands"
import { ToDos } from "./ToDos"
import { Issues } from "./Issues"
import { Transcripts, type WaitingRequest } from "./Transcripts"
import {
  reviewThreadHosting,
  reviewColumns,
  type ReviewedRevision,
  stopOnHost,
} from "./reviewHosting"
import { annotateUnit } from "./wideEvents"
import { warn } from "./diagnosticLog"

const branchLock = WriteLock.keyed("Threads.branch")

const threadWriteLock = WriteLock.keyed("ThreadWrite")

const threadRowsLock = WriteLock.single("ThreadRows")

const NEW_THREAD_UNSENT = "new-thread"

const STOPS_AT_ONCE = 4

const NAMES_AT_ONCE = 4

const threadRemoved = () => Effect.fail(new ThreadError({ message: "This Thread was removed." }))

const changesOf = (files: ReadonlyArray<ChangedFile>) =>
  new ThreadChanges({
    id: changesId(files),
    files,
  })

const sameHeads = Schema.toEquivalence(Schema.ReadonlyMap(Schema.String, Schema.NullOr(ThreadHead)))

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

const reachOver = (from: Thread, harness: AgentHarness): PermissionMode =>
  from.lead !== null && from.permissionMode === "auto" && harness === "pi"
    ? "bypassPermissions"
    : modeOf(from)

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

const messageFrom = ({ id, name }: Thread) => AgentMessage.make({ sender: name, threadId: id })

const refuseMessage = (sender: Thread, target: Thread) =>
  refuseReach({ place: sender.place, permissionMode: reachOver(sender, target.harness) }, target, {
    leavesSandbox:
      "A Thread in a Sandbox can only message Threads in a Sandbox. Ask the user to message one on this device.",
    asksLess:
      "That Thread asks the user less than you do, so you can't send it a message. Ask the user to.",
  })

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't read or save your Threads. Try again." }),
)

type Purpose = Data.TaggedEnum<{
  Work: {
    readonly packs: ReadonlyArray<string>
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

type ThreadSetup = Omit<NewThread, "permissionMode" | "message" | "images">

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

export interface FinishedThread {
  readonly thread: Thread
  readonly ended: TurnEnd
}

export interface SettlementHistory {
  readonly thread: Thread
  readonly keptGoing: DateTime.Utc | undefined
  readonly settledByHand: DateTime.Utc | undefined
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

export class Threads extends Context.Service<
  Threads,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<Thread>, ThreadError>
    readonly admitPeer: (
      swarm: Swarm,
      member: SwarmMember,
      worktree: { readonly folder: string; readonly branch: string | null },
    ) => Effect.Effect<void, ThreadError>
    readonly watchWaiting: () => Stream.Stream<ReadonlyArray<WaitingThread>>
    readonly watchFinished: () => Stream.Stream<ReadonlyArray<FinishedThread>>
    readonly watchThreadCleanup: () => Stream.Stream<ReadonlyArray<string>, ThreadError>
    readonly confirmThreadCleanup: (threadId: string) => Effect.Effect<void, ThreadError>
    readonly watchFailedRemovals: () => Stream.Stream<ReadonlyArray<FailedRemoval>>
    readonly keptGoing: Stream.Stream<ReadonlyMap<string, DateTime.Utc>>
    readonly bringBack: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly settledByHand: Stream.Stream<ReadonlyMap<string, DateTime.Utc>>
    readonly settlementHistory: (threadId: string) => Effect.Effect<SettlementHistory | undefined>
    readonly settle: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly markTurnSeen: (
      threadId: string,
      endedAt: DateTime.Utc,
    ) => Effect.Effect<void, ThreadError>
    readonly readTranscript: (
      threadId: string,
      turns: number,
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
      repository: FollowedRepository,
      chosen: ChosenSkills,
    ) => Effect.Effect<ReadonlyArray<AgentCommand>, InvalidLocalCheckout | ThreadError>
    readonly commands: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<AgentCommand>, ThreadNotFound | ThreadError>
    readonly newThreadDefaultBranch: (
      place: ThreadPlace,
      repository: FollowedRepository,
    ) => Effect.Effect<string | null, InvalidLocalCheckout | ConnectionError | ThreadError>
    readonly newThreadBranches: (
      place: ThreadPlace,
      repository: FollowedRepository,
    ) => Effect.Effect<ReadonlyArray<string>, InvalidLocalCheckout | ConnectionError | ThreadError>
    readonly searchNewThreadFiles: (
      place: ThreadPlace,
      repository: FollowedRepository,
      baseBranch: string,
      query: string,
    ) => Effect.Effect<ReadonlyArray<string>, InvalidLocalCheckout | ThreadError>
    readonly searchFiles: (
      threadId: string,
      query: string,
    ) => Effect.Effect<ReadonlyArray<string>, ThreadNotFound | ThreadError>
    readonly existingFiles: (
      threadId: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string>, ThreadNotFound | ThreadError>
    readonly file: (
      threadId: string,
      path: string,
    ) => Effect.Effect<ThreadFile, ThreadNotFound | ThreadError>
    readonly placeOf: (threadId: string) => Effect.Effect<ThreadPlace, ThreadNotFound>
    readonly create: (input: NewThread) => Effect.Effect<Thread, InvalidLocalCheckout | ThreadError>
    readonly createLead: (
      input: NewLead,
    ) => Effect.Effect<Thread, InvalidLocalCheckout | ThreadError>
    readonly createFrom: (
      parentId: string,
      input: Omit<NewThread, "permissionMode">,
      issue: number | null,
    ) => Effect.Effect<Thread, ThreadNotFound | InvalidLocalCheckout | ThreadError>
    readonly findLead: (threadId: string) => Effect.Effect<Thread, ThreadNotFound | ThreadError>
    readonly leadOf: (threadId: string) => Effect.Effect<Option.Option<string>>
    readonly changeLead: (
      threadId: string,
      lead: Lead,
    ) => Effect.Effect<Thread, ThreadNotFound | ThreadError>
    readonly createForReview: (input: NewReviewThread) => Effect.Effect<Thread, ThreadError>
    readonly reviewThreads: Effect.Effect<
      ReadonlyArray<{ readonly id: string; readonly folder: string }>
    >
    readonly dropReviewCheckout: (
      threadId: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadBusy | ThreadError>
    readonly refuseReviewFrom: (
      threadId: string,
    ) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly send: (
      threadId: string,
      input: SentMessage,
      feedback?: ReadonlyArray<string>,
    ) => Effect.Effect<MessageDelivery, ThreadNotFound | RequestWaiting | ThreadError>
    readonly deliverSwarm: (
      swarmId: string,
      post: SwarmPost,
      receipt: SwarmReceipt,
    ) => Effect.Effect<MessageDelivery, ThreadNotFound | RequestWaiting | ThreadError>
    readonly sendFrom: (
      sender: { readonly threadId: string } | { readonly name: string },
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
    ) => Effect.Effect<void, ThreadNotFound | ThreadBusy | ThreadError>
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
    readonly changeModel: (
      threadId: string,
      choice: ModelChoice,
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
    ) => Effect.Effect<Option.Option<ThreadHead>, ThreadNotFound | ThreadError>
    readonly refreshBranch: (
      threadId: string,
    ) => Effect.Effect<Option.Option<ThreadHead>, ThreadNotFound | ThreadError>
    readonly heads: () => Stream.Stream<ReadonlyMap<string, ThreadHead | null>>
    readonly whenIdle: (typeof ThreadTurns.Service)["whenIdle"]
  }
>()("@glass/server/Threads") {
  static readonly layer = Layer.effect(
    Threads,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const transcripts = yield* Transcripts
      const swarms = yield* SwarmStore
      const conversation = yield* SwarmConversation
      const localPlacement = yield* LocalPlacement
      const sandboxes = yield* Sandboxes
      const activityLog = yield* ActivityLog
      const turns = yield* ThreadTurns
      const notes = yield* FeedbackNotes
      const leadNotes = yield* LeadNotes
      const skillPacks = yield* SkillPacks
      const toDos = yield* ToDos
      const issues = yield* Issues
      const subscriptions = yield* Subscriptions
      const localSkills = yield* LocalSkills
      const fs = yield* FileSystem.FileSystem
      const checkouts = yield* Checkouts
      const newId = yield* NewId

      const savedThreads = yield* sql`
        SELECT t.id, t.name, t.sandbox_provider AS sandboxProvider, t.owner, t.repo,
          t.base_branch AS baseBranch, t.branch, t.harness, t.model, t.effort,
          t.permission_mode AS permissionMode, t.local_skills AS localSkills, t.folder,
          t.created_at AS createdAt, t.review_brief IS NOT NULL AS forReview,
          t.started_by AS startedBy, t.swarm_id AS swarmId, t.issue, t.branch_naming AS branchNaming,
          l.mark AS leadMark, t.removing, t.head, t.changed
        FROM thread t LEFT JOIN lead l ON l.thread_id = t.id
        ORDER BY t.created_at DESC
      `.pipe(Effect.flatMap(decodeStored), Effect.orDie)

      const packsOfThreads = yield* skillPacks.threadPacks.pipe(Effect.orDie)

      const [active, removing] = Arr.partition(savedThreads, ({ removing: saved, ...thread }) => {
        const row = toRow(thread, packsOfThreads.get(thread.id) ?? [])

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

      const recordSettled = (threadId: string, at: DateTime.Utc) =>
        Effect.gen(function* () {
          yield* threadWriteLock.held

          yield* SubscriptionRef.update(settledByHand, (current) =>
            new Map(current).set(threadId, at),
          )
        })

      const keepGoing = Effect.fnUntraced(function* (threadId: string) {
        const now = yield* DateTime.now

        yield* sql`
          UPDATE thread SET kept_going_at = ${DateTime.formatIso(now)} WHERE id = ${threadId}
        `.pipe(stored("save a Thread"))
        yield* setKeptGoing(threadId, now)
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

      const saveBranch = (threadId: string, change: BranchChange, naming?: BranchNaming) =>
        threadRowsLock.step({
          check: Effect.gen(function* () {
            const found = yield* find(threadId)

            return { found, branchNaming: naming ?? found.branchNaming }
          }),
          save: ({ branchNaming }) =>
            sql`UPDATE thread SET ${sql.update({ ...change, branch_naming: encodeBranchNaming(branchNaming) })} WHERE id = ${threadId}`.pipe(
              stored("save a Thread's branch"),
            ),
          apply: ({ found, branchNaming }) =>
            replaceRow({ ...found, thread: threadWith(found.thread, change), branchNaming }),
        })

      const chooseBranch = Effect.fnUntraced(function* (threadId: string, suggested: string) {
        const { thread } = yield* find(threadId)
        const { repository } = thread

        const taken = [
          ...(yield* placementFor(thread.place).takenBranches(repository, suggested)),
          ...branchesHeldBesides(thread, yield* SubscriptionRef.get(rows)),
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
        save: (threadId, { change, naming }) =>
          find(threadId).pipe(
            Effect.flatMap(({ thread }) =>
              saveBranch(
                threadId,
                thread.lead === null ? change : Struct.omit(change, ["name"]),
                naming,
              ),
            ),
          ),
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

      const sentSkills = <E>(
        harness: AgentHarness,
        local: boolean,
        packs: Effect.Effect<ReadonlyArray<SkillSource>, SkillPackError>,
        failed: (
          cause: SkillPackError | LocalSkillsError,
        ) => Effect.Effect<ReadonlyArray<SkillSource>, E>,
      ) =>
        Effect.all(
          [
            local
              ? localSkills.source(harness).pipe(Effect.map(Option.toArray), Effect.catch(failed))
              : Effect.succeed([]),
            packs.pipe(Effect.catch(failed)),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.map(([found, sent]) => skillsToSend(harness, { local: found, packs: sent })))

      const skillsOf = (thread: Thread) =>
        sentSkills(
          thread.harness,
          thread.localSkills,
          skillPacks.threadSkills(thread.id),
          ({ message }) => Effect.fail(new ThreadError({ message })),
        )

      const chosenSkills = (harness: AgentHarness, place: ThreadPlace, chosen: ChosenSkills) =>
        sentSkills(
          harness,
          sendsLocalSkills(place, chosen.localSkills),
          skillPacks.currentSkills(chosen.skillPacks),
          (cause) =>
            warn("Couldn't read the skills a new Thread's commands would include", cause).pipe(
              Effect.as([]),
            ),
        )

      const turnBrief =
        ({ id, name, swarmId, lead }: Thread): ClaimedThread["brief"] =>
        (turnId) => {
          if (swarmId !== null)
            return swarmWork.exclusive(swarmId, swarms.find(swarmId)).pipe(
              Effect.flatMap((swarm) => conversation.brief(swarm, id, turnId)),
              Effect.map((swarm) => ({ swarm })),
            )

          if (lead !== null)
            return leadNotes
              .text(id, MANDATE_NOTE)
              .pipe(Effect.map((mandate) => ({ mandate: { name, mandate } })))

          return Effect.succeed({})
        }

      const threadOf = (row: PlacedThread): ClaimedThread => {
        const hosting = hostingOf(row)
        const { id, harness, model, effort, permissionMode, lead, swarmId } = row.thread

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

              yield* boundHostCall(
                client.StartThread({
                  threadId: id,
                  harness,
                  folder: row.folder,
                  review: brief,
                  skills,
                  lead: lead !== null,
                  swarm: swarmId !== null,
                }),
                HOST_START_DEADLINE,
              )
            }),
          settings: { model, effort, permissionMode },
          brief: turnBrief(row.thread),
          prepareHost: prepareHostOf(id).pipe(Effect.catchTag("ThreadNotFound", threadRemoved)),
          connectedHost: hosting.connectedHost(row),
        }
      }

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

      const saveHead = (threadId: string, branch: string | null, head: ThreadHead) =>
        threadRowsLock.step({
          check: find(threadId),
          save: ({ thread: { swarmId } }) =>
            sql`UPDATE thread SET ${sql.update({ branch, head: head.commit, changed: head.changed ? 1 : 0 })}
                WHERE ${swarmId === null ? sql`id = ${threadId}` : sql`swarm_id = ${swarmId}`}`.pipe(
              stored("save the head of a Thread's branch"),
            ),
          apply: ({ thread: { swarmId } }) =>
            SubscriptionRef.update(rows, (current) =>
              current.map((item) =>
                item.thread.id === threadId || (swarmId !== null && item.thread.swarmId === swarmId)
                  ? { ...item, thread: threadWith(item.thread, { branch }), head }
                  : item,
              ),
            ),
        })

      const readBranch = Effect.fnUntraced(function* (
        threadId: string,
        hostOf: (
          hosting: ThreadHosting,
          row: PlacedThread,
        ) => Effect.Effect<Option.Option<HostClient>, ThreadError>,
      ) {
        const row = yield* find(threadId)

        if (row.forReview) return Option.none<ThreadHead>()

        const hosting = hostingOf(row)
        const host = yield* hostOf(hosting, row)

        if (Option.isNone(host)) return Option.none<ThreadHead>()

        const baseRef = yield* hosting.baseRef(row)

        return yield* branchLock.exclusive(
          row.thread.swarmId === null ? threadId : swarmBranch(row.thread.swarmId),
          Effect.gen(function* () {
            const { branch, ...head } = yield* boundHostCall(
              host.value.ReadBranch({ folder: row.folder, baseRef }),
            ).pipe(Effect.mapError(asThreadError))

            yield* saveHead(threadId, branch, head)

            return Option.some(head)
          }),
        )
      })

      const followBranch = Effect.fn("Threads.followBranch")((threadId: string) =>
        readBranch(threadId, (hosting, row) => hosting.connectedHost(row)),
      )

      const refreshBranch = Effect.fn("Threads.refreshBranch")((threadId: string) =>
        readBranch(threadId, (hosting, row) =>
          inSandbox(row.thread.place) ? hosting.connectedHost(row) : hosting.hostIfPrepared(row),
        ),
      )

      const insert = Effect.fnUntraced(function* (
        placed: PlacedThread,
        purpose: Purpose,
        discard: Effect.Effect<void> = Effect.void,
      ) {
        const { id, place, repository } = placed.thread

        const purposed = Purpose.$match(purpose, {
          Work: ({ packs, first, lead, naming }) => ({
            packs,
            naming,
            startLead:
              lead === null
                ? Effect.void
                : sql`INSERT INTO lead ${sql.insert({ thread_id: id, mark: lead.mark })}`.pipe(
                    Effect.andThen(leadNotes.start(id, placed.thread.createdAt)),
                  ),
            columns: { review_brief: null, reviewed_revision: null },
            linked:
              first === null || isPeerMessage(first.context)
                ? Effect.void
                : toDos.linkThread(id, mentionedToDoIds(first.message)),
            firstTurn: first,
          }),
          Review: ({ brief, reviewed, first }) => ({
            packs: [],
            naming: Named.make({}),
            startLead: Effect.void,
            columns: reviewColumns(brief, reviewed),
            linked: Effect.void,
            firstTurn: { ...first, context: AgentReviewTurn.make({}) },
          }),
        })

        const save = Effect.gen(function* () {
          let permissionMode = placed.thread.permissionMode
          const source = purposed.firstTurn?.context

          if (isPeerMessage(source)) {
            const inviter =
              source.threadId === undefined ? undefined : (yield* rowFor(source.threadId))?.thread

            if (inviter?.swarmId !== placed.thread.swarmId)
              return yield* new ThreadError({
                message: "The inviting Thread no longer belongs to this Swarm.",
              })

            if (asksLessThan(modeOf(placed.thread), modeOf(inviter)))
              permissionMode = startingPermissionMode(place, placed.thread.harness, modeOf(inviter))
          }

          const thread = threadWith(placed.thread, {
            permissionMode,
            skillPacks: yield* skillPacks.pinForThread(id, purposed.packs),
          })

          yield* annotateThread(thread)
          yield* sql`INSERT INTO thread ${sql.insert({
            id,
            name: thread.name,
            sandbox_provider: sandboxProviderOf(place),
            owner: repository.owner,
            repo: repository.repo,
            base_branch: thread.baseBranch,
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
            swarm_id: thread.swarmId,
            issue: thread.issue,
            branch_naming: encodeBranchNaming(purposed.naming),
            ...purposed.columns,
          })}`

          yield* purposed.startLead

          yield* purposed.linked

          return thread
        }).pipe(
          Effect.catchTags({
            SkillPackNotFound: ({ name }) =>
              Effect.fail(
                new ThreadError({
                  message: `The Skill pack ${name} was removed. Choose the Thread's Skill packs again.`,
                }),
              ),
            SkillPackError: ({ message }) => Effect.fail(new ThreadError({ message })),
          }),
          stored("save a Thread"),
        )

        let committed = false

        const publish = (thread: Thread) =>
          Effect.gen(function* () {
            committed = true
            yield* SubscriptionRef.update(rows, (current) => [
              { ...placed, thread, branchNaming: purposed.naming, head: null },
              ...current,
            ])
            yield* setKeptGoing(id, thread.createdAt)
          })

        const operation = threadRowsLock.step({
          check: Effect.void,
          save: () =>
            threadRowsLock.held.pipe(
              Effect.andThen(
                transcripts.createThread(
                  id,
                  purposed.firstTurn === null
                    ? null
                    : { ...purposed.firstTurn, feedback: [], redelivers: false },
                  save,
                  publish,
                ),
              ),
            ),
          apply: (_, thread) => Effect.succeed(thread),
        })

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
          repository: new FollowedRepository({ owner: pullRequest.owner, repo: pullRequest.repo }),
          baseBranch: revision.base,
          branch: null,
          harness: input.harness,
          model: input.model,
          effort: input.effort,
          permissionMode: null,
          skillPacks: [],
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
          lead,
          startedBy,
          issue,
          about,
        }: {
          readonly first: FirstMessage | null
          readonly lead: Pick<NewLead, "name" | "mark"> | null
          readonly startedBy: string | null
          readonly issue: number | null
          readonly about: string
        },
      ) {
        const { repository, baseBranch, harness, model, effort, place } = input
        const placement = yield* placementRunning(place, harness)

        const id = newId(about)
        const branch = placeholderBranch(id)
        const { folder, discard } = yield* placement.place(repository, baseBranch, branch)

        const thread = new Thread({
          id,
          name: lead?.name ?? branch,
          place,
          repository,
          baseBranch,
          branch,
          harness,
          model,
          effort,
          permissionMode,
          skillPacks: [],
          localSkills: sendsLocalSkills(place, input.localSkills),
          createdAt: yield* DateTime.now,
          sandbox: null,
          lead: lead === null ? null : { mark: lead.mark },
          startedBy,
          issue,
        })

        const naming = Naming.make({ placeholder: branch, request: about })

        const created = yield* insert(
          { thread, folder, forReview: false },
          Purpose.Work({ packs: input.skillPacks, first, lead, naming }),
          discard,
        )

        yield* branchNaming.name(thread.id)

        yield* activityLog.record(
          ThreadStarted.make({
            threadId: thread.id,
            name: thread.name,
            repository,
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
            lead: null,
            startedBy: null,
            issue: null,
            about: input.message,
          },
        )
      })

      const admitPeer = Effect.fn("Threads.admitPeer")(function* (
        swarm: Swarm,
        member: SwarmMember,
        { folder, branch }: { readonly folder: string; readonly branch: string | null },
      ) {
        const { threadId, harness, model, effort, name } = member

        const admitted = yield* sql`SELECT id FROM thread WHERE id = ${threadId}`.pipe(
          stored("check a Swarm member's admission"),
        )

        if (admitted.length > 0) return

        yield* offeredModel(yield* usableModels(localPlacement, harness), member)

        if (memberOf(yield* swarms.find(swarm.id), threadId)?.state !== "invited") return

        const inviter = member.invitedBy === null ? undefined : memberOf(swarm, member.invitedBy)

        if (member.invitedBy !== null && !inviter)
          yield* new ThreadError({
            message: "The inviting Thread no longer belongs to this Swarm.",
          })

        const thread = new Thread({
          id: threadId,
          name,
          harness,
          model,
          effort,
          place: localPlace,
          swarmId: swarm.id,
          repository: swarm.repository,
          baseBranch: swarm.baseBranch,
          branch,
          permissionMode: startingPermissionMode(localPlace, harness, swarm.permissionMode),
          skillPacks: [],
          localSkills: false,
          createdAt: yield* DateTime.now,
          sandbox: null,
        })

        yield* insert(
          { thread, folder, forReview: false },
          Purpose.Work({
            packs: [],
            first: {
              message: member.purpose ?? swarm.objective,
              images: [],
              context:
                inviter === undefined
                  ? null
                  : AgentMessage.make({
                      threadId: inviter.threadId,
                      sender: inviter.name,
                      peer: true,
                    }),
            },
            lead: null,
            naming: Named.make({}),
          }),
        )
      })

      const createLead = Effect.fn("Threads.createLead")(function* (input: NewLead) {
        return yield* createWith(
          input,
          startingPermissionMode(input.place, input.harness, input.permissionMode),
          {
            first: null,
            lead: input,
            startedBy: null,
            issue: null,
            about: input.name,
          },
        )
      })

      const createFrom = Effect.fn("Threads.createFrom")(function* (
        parentId: string,
        input: Omit<NewThread, "permissionMode">,
        issue: number | null,
      ) {
        const parent = (yield* find(parentId)).thread

        if (parent.swarmId !== null)
          return yield* new ThreadError({
            message: "Use swarm_recruit to propose a fresh peer to the user.",
          })

        const forIssue = yield* issues.forNewThread(parent, issue)

        const reach = reachOver(parent, input.harness)
        const permissionMode = startingPermissionMode(input.place, input.harness, reach)

        yield* refuseReach(
          { place: parent.place, permissionMode: reach },
          { place: input.place, permissionMode },
          {
            leavesSandbox:
              "A Thread in a Sandbox can only create Threads in a Sandbox. Ask the user to start one on this device.",
            asksLess:
              "A Thread in a Sandbox would ask the user less than you do, so you can't create one there. Create it on this device instead, or ask the user to.",
          },
        )

        const context =
          parent.lead === null
            ? null
            : StartedByLead.make({
                lead: parent.name,
                rules: yield* leadNotes.text(parent.id, RULES_NOTE),
              })

        return yield* createWith(input, permissionMode, {
          first: { ...input, context },
          lead: null,
          startedBy: parent.id,
          issue: forIssue,
          about: input.message,
        })
      })

      const refuseReviewFrom = Effect.fn("Threads.refuseReviewFrom")(function* (threadId: string) {
        const starter = (yield* find(threadId)).thread

        if (starter.swarmId !== null)
          yield* new ThreadError({
            message: "Ask the user to start an Agent review outside this Swarm.",
          })

        yield* refuseReach(
          starter,
          { place: localPlace, permissionMode: "bypassPermissions" },
          {
            leavesSandbox:
              "An Agent review runs on this device, so a Thread in a Sandbox can't start one. Ask the user to.",
            asksLess:
              "An Agent review asks the user less than you do, so you can't start one. Ask the user to.",
          },
        )
      })

      const findWritable = (threadId: string) =>
        find(threadId).pipe(Effect.tap(() => sandboxes.refuseIfGone(threadId)))

      const send = Effect.fn("Threads.send")(function* (
        threadId: string,
        { message, images }: SentMessage,
        feedback: ReadonlyArray<string> = [],
        context: typeof AgentMessage.Type | null = null,
      ) {
        return yield* writeTo(threadId, findWritable(threadId), () =>
          turns.send(
            threadId,
            {
              message,
              images,
              context,
            },
            notes.take(threadNotes(threadId), feedback),
          ),
        )
      })

      const deliverSwarm = (
        swarmId: string,
        { author, text }: SwarmPost,
        { id, threadId }: SwarmReceipt,
      ) =>
        writeTo(
          threadId,
          Effect.gen(function* () {
            const { thread } = yield* findWritable(threadId)

            if (thread.swarmId !== swarmId)
              return yield* new ThreadError({ message: "That Thread isn't in this Swarm." })

            if (author === null) return null
            const { thread: sender } = yield* find(author)

            if (sender.swarmId !== swarmId || sender.id === threadId)
              return yield* new ThreadError({ message: "Choose another peer in this Swarm." })
            yield* refuseMessage(sender, thread)

            return AgentMessage.make({ sender: sender.name, threadId: author, peer: true })
          }),
          (context) => turns.send(threadId, { message: text, images: [], context, deliveryId: id }),
        )

      const sendFrom = Effect.fn("Threads.sendFrom")(function* (
        source: { readonly threadId: string } | { readonly name: string },
        threadId: string,
        input: SentMessage,
      ) {
        const target = (yield* find(threadId)).thread

        if (target.swarmId !== null)
          return yield* new ThreadError({
            message: "A Swarm member receives messages through its Swarm.",
          })

        if ("name" in source)
          return yield* send(
            threadId,
            input,
            [],
            target.lead === null ? null : AgentMessage.make({ sender: source.name }),
          )

        const senderId = source.threadId

        if (senderId === threadId)
          return yield* new ThreadError({
            message: "A Thread can't send a message to itself.",
          })

        const sender = (yield* find(senderId)).thread

        if (sender.swarmId !== null)
          return yield* new ThreadError({
            message: "Use swarm_send to coordinate with the other peers.",
          })

        yield* refuseMessage(sender, target)

        const labelled =
          target.lead !== null || (sender.lead !== null && target.startedBy === sender.id)

        return yield* send(threadId, input, [], labelled ? messageFrom(sender) : null)
      })

      const steer = Effect.fn("Threads.steer")(function* (threadId: string, input: MessageInput) {
        yield* writeTo(threadId, findWritable(threadId), (row) =>
          turns.steer(threadOf(row), { ...input, context: null }),
        )
      })

      const steerFrom = Effect.fn("Threads.steerFrom")(function* (
        lead: Thread,
        threadId: string,
        { message, images }: SentMessage,
      ) {
        const { thread: target } = yield* findStartedBy(
          lead,
          threadId,
          "You didn't start that Thread, so you can't steer it. Send the message without steer, or ask the user to steer it.",
        )

        yield* refuseMessage(lead, target)

        return yield* writeTo(threadId, findWritable(threadId), (row) =>
          turns.steer(threadOf(row), { message, images, context: messageFrom(lead) }),
        )
      })

      const bringBack = Effect.fn("Threads.bringBack")(function* (threadId: string) {
        yield* writeTo(threadId, find(threadId), () => Effect.void)
      })

      const settle = Effect.fn("Threads.settle")(function* (threadId: string) {
        yield* threadWriteLock.step(threadId, {
          check: Effect.gen(function* () {
            const found = yield* find(threadId)

            if (found.thread.lead !== null)
              return yield* new ThreadError({
                message: "A Lead isn't settled. Retire it instead.",
              })

            return found
          }),
          save: () =>
            Effect.gen(function* () {
              const now = yield* DateTime.now

              yield* subscriptions.endAll(threadId)
              yield* sql`
                UPDATE thread SET settled_at = ${DateTime.formatIso(now)} WHERE id = ${threadId}
              `.pipe(stored("save a Thread"))

              return now
            }),
          apply: (found, now) => recordSettled(threadId, now).pipe(Effect.as(found)),
          after: (found) =>
            Effect.gen(function* () {
              const thread = threadOf(found)

              yield* turns.stop(thread)

              yield* Effect.forEach(
                yield* transcripts.backgroundTasks(threadId),
                ({ taskId }) =>
                  turns
                    .stopBackgroundTask(thread, taskId)
                    .pipe(
                      Effect.catch((cause) =>
                        warn("Couldn't stop a background task while settling", cause),
                      ),
                    ),
                { concurrency: STOPS_AT_ONCE, discard: true },
              )
            }),
        })
      })

      const sendQueued = Effect.fn("Threads.sendQueued")(function* (
        threadId: string,
        queuedId: string,
      ) {
        yield* writeTo(threadId, findWritable(threadId), () => turns.sendQueued(threadId, queuedId))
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
        const hosting = hostingOf(row)

        const host = yield* hosting.hostIfPrepared(row)

        if (Option.isNone(host)) return changesOf([])

        const baseRef = yield* hosting.baseRef(row)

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
        ({
          place,
          repository,
          baseBranch,
        }: {
          place: ThreadPlace
          repository: FollowedRepository
          baseBranch: string
        }) => placementFor(place).files(repository, baseBranch),
      )

      const searchFiles = (threadId: string, query: string) =>
        listedByHost(threadId, (host, row) => host.SearchFiles({ folder: row.folder, query })).pipe(
          Effect.withSpan("Threads.searchFiles"),
        )

      const existingFiles = (threadId: string, paths: ReadonlyArray<string>) =>
        listedByHost(threadId, (host, row) =>
          host.ExistingFiles({ folder: row.folder, paths }),
        ).pipe(Effect.withSpan("Threads.existingFiles"))

      const file = (threadId: string, path: string) =>
        onHost(
          threadId,
          (host, row) => host.ReadFile({ folder: row.folder, path }),
          new ThreadError({
            message: "This Thread's folder isn't ready yet. Try again once it's up.",
          }),
        ).pipe(Effect.withSpan("Threads.file"))

      const placeOf = (threadId: string): Effect.Effect<ThreadPlace, ThreadNotFound> =>
        find(threadId).pipe(Effect.map(({ thread }) => thread.place))

      const update = Effect.fn("Threads.update")(function* (
        threadId: string,
        change: Partial<Pick<Thread, "model" | "effort" | "permissionMode">>,
      ) {
        const saved = yield* threadRowsLock.step({
          check: find(threadId).pipe(Effect.map((found) => threadWith(found.thread, change))),
          save: (next) =>
            sql`
              UPDATE thread SET model = ${next.model}, effort = ${next.effort},
                permission_mode = ${next.permissionMode}
              WHERE id = ${threadId}
            `.pipe(stored("save a Thread's settings")),
          apply: (next) => replace(next).pipe(Effect.as(next)),
        })

        return yield* withSandbox(saved)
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

      const changeLead = Effect.fn("Threads.changeLead")(function* (threadId: string, lead: Lead) {
        const saved = yield* threadRowsLock.step({
          check: findLead(threadId).pipe(Effect.map((found) => threadWith(found, { lead }))),
          save: (next) =>
            sql`
              UPDATE lead SET mark = ${lead.mark} WHERE thread_id = ${next.id}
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

        if (
          thread.swarmId !== null &&
          asksLessThan(permissionMode, thread.permissionMode) &&
          !(yield* transcripts.idle(threadId))
        )
          return yield* new ThreadError({
            message:
              "Wait for this peer's running and queued work to finish before increasing its permissions.",
          })

        return yield* update(threadId, { permissionMode })
      })

      const answer = Effect.fn("Threads.answer")(function* (
        threadId: string,
        requestId: string,
        given: RequestAnswer,
      ) {
        return yield* turns.answer(threadOf(yield* find(threadId)), requestId, given)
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

        const part = ((yield* transcripts.waitingNow).get(threadId) ?? []).find(
          (waiting) => waiting.part.requestId === requestId,
        )?.part

        if (part === undefined) return yield* new RequestNotWaiting()

        if (Predicate.isTagged(part, "PermissionRequest"))
          return yield* new ThreadError({
            message:
              "That's a Permission request, and only the user allows or denies those, in the Inbox or the Thread. Leave it to them.",
          })

        const given = LeadAnswer.make({ answers, lead: lead.name })

        if (answerRequest(part, given) === undefined)
          return yield* new ThreadError({
            message:
              "That answer doesn't fit the Question. Give one reply per question, in order, each either the labels you chose from its options (one, unless it allows several) or your own words where it allows them, not both.",
          })

        return yield* turns.answer(threadOf(target), requestId, given)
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

      const remove = Effect.fn("Threads.remove")(function* (threadId: string) {
        const job = yield* beginRemoval(threadId, removals.begin(threadId, false))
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

            if ((yield* find(threadId)).thread.swarmId !== null) return "unwanted" as const

            if (!discardUncommitted) {
              const reason = yield* keptBecause(threadId, true)

              if (Option.isSome(reason)) return reason.value
            }

            return yield* removals.begin(threadId, !discardUncommitted)
          }),
        )

        if (Predicate.isString(begun)) return begun

        yield* Fiber.join(begun)

        return "removed" as const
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

      const finishedFrom = (source: Stream.Stream<ReadonlyArray<ThreadRow>>) =>
        Stream.zipLatest(source, transcripts.unseen).pipe(
          Stream.map(([current, unseen]) =>
            current.flatMap(({ thread }): ReadonlyArray<FinishedThread> => {
              const ended = unseen.get(thread.id)

              return ended === undefined || shownEnd(thread, ended) === null
                ? []
                : [{ thread, ended }]
            }),
          ),
        )

      yield* removals.resume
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
          }
        }),
        settle,
        watch: () => placed.pipe(Stream.map((current) => current.map(({ thread }) => thread))),
        heads: () =>
          rowChanges.pipe(
            Stream.map((current) => new Map(current.map(({ thread, head }) => [thread.id, head]))),
            Stream.changesWith(sameHeads),
          ),
        transcript: (threadId) =>
          Stream.unwrap(find(threadId).pipe(Effect.as(transcripts.watch(threadId)))),
        readTranscript: (threadId, latest) =>
          find(threadId).pipe(
            Effect.flatMap(({ thread }) =>
              thread.swarmId === null
                ? transcripts.read(threadId, latest)
                : Effect.fail(
                    new ThreadError({ message: "A Swarm member's transcript is private." }),
                  ),
            ),
          ),
        loadEarlierTurns: (threadId, before) =>
          find(threadId).pipe(Effect.andThen(transcripts.loadEarlier(threadId, before))),
        harnesses: (place) => placementFor(place).harnesses,
        refreshHarness: (harness, place) => placementFor(place).refreshHarness(harness),
        models: (harness, place) => usableModels(placementFor(place), harness),
        newThreadCommands: (harness, place, repository, chosen) =>
          placementRunning(place, harness).pipe(
            Effect.flatMap((placement) =>
              chosenSkills(harness, place, chosen).pipe(
                Effect.flatMap((skills) => placement.commands(harness, repository, skills)),
              ),
            ),
          ),
        newThreadDefaultBranch: (place, repository) =>
          placementFor(place).defaultBranch(repository),
        newThreadBranches: (place, repository) => placementFor(place).branches(repository),
        commands,
        searchNewThreadFiles: (place, repository, baseBranch, query) =>
          searchBranch({ place, repository, baseBranch }, query),
        searchFiles,
        existingFiles,
        file,
        placeOf,
        create,
        admitPeer,
        createLead,
        createFrom,
        findLead,
        leadOf,
        changeLead,
        createForReview,
        reviewThreads: SubscriptionRef.get(rows).pipe(
          Effect.map((current) =>
            current.flatMap(({ thread, folder, forReview }) =>
              forReview ? [{ id: thread.id, folder }] : [],
            ),
          ),
        ),
        dropReviewCheckout,
        refuseReviewFrom,
        send,
        sendFrom,
        deliverSwarm,
        answerFrom,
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
        watchFinished: () => finishedFrom(placed),
        watchThreadCleanup: removals.watchCleanup,
        confirmThreadCleanup: removals.cleaned,
        watchFailedRemovals: removals.watchFailed,
        markTurnSeen: transcripts.markSeen,
        followBranch,
        refreshBranch,
        whenIdle: turns.whenIdle,
        changeModel: update,
        changePermissionMode: (threadId, mode) =>
          threadWriteLock.exclusive(threadId, changePermissionMode(threadId, mode)),
        answer,
        keptBecause,
        remove,
        removeIf,
      })
    }),
  )
}
