import {
  Thread,
  ThreadError,
  type AgentHarness,
  type AgentEvent,
  answerMessage,
  answerRequest,
  type BackgroundTask,
  endTurnEvents,
  AgentStatusesChanged,
  FeedbackNote,
  type BackgroundActivity,
  backgroundActivityOf,
  type HostAnswer,
  isAsync,
  isFromAgent,
  isRequestPart,
  isWaiting,
  Image,
  type MessageDelivery,
  PartAppended,
  PartSet,
  QuestionAnswered,
  RanOn,
  RequestNotWaiting,
  ThreadBusy,
  QueuedMessagesChanged,
  QueuedMessage,
  QueuedMessageStarted,
  startedOnItsOwn,
  type RequestPart,
  requestPartTags,
  SentMessage,
  SetupChanged,
  SetupRun,
  StatusChanged,
  TranscriptSnapshot,
  type Transcript,
  type TranscriptUpdate,
  Turn,
  TurnEnd,
  TurnEnded,
  type ToolCallPart,
  type TurnEnding,
  TurnContext,
  QueuedContext,
  MessageContext,
  EarlierTurns,
  type MessageWithContext,
  plainMessage,
  TurnPart,
  TurnHandedOver,
  TurnStarted,
  type Update,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  Data,
  DateTime,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Predicate,
  PubSub,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient, type Statement } from "effect/sql"
import { randomUUID } from "node:crypto"
import { feedbackText } from "./turnActivity"
import { type StorageCause, storedOr } from "./storedOr"
import {
  type CanceledFrom,
  type ThreadEvent,
  type ThreadState,
  type ThreadWrite,
  type StartingTurn,
  toRequeue,
  stepThread,
} from "./threadState"
import type { HostEvent } from "./agentHost/protocol"
import type { UnseenTurns } from "./handoff"
import type { SavedThrough } from "./hostJournal"
import { type Held, WriteLock } from "./writeLock"
import { givenBack, type OwedWork, owedWork } from "./cutOffTurns"
import { saidDirectlySql } from "./saidDirectlySql"
import {
  stateOf,
  stepTurn,
  takesParts,
  type TurnEvent,
  TurnStateRow,
  type TurnState,
} from "./turnState"
import { recordUnit } from "./wideEvents"
import { warn } from "./diagnosticLog"

const threadLock = WriteLock.keyed("Transcripts.thread")

type TranscriptsLock = Held<"Transcripts.thread">

const writing = <A, E, R>(statement: Effect.Effect<A, E, R>) =>
  Effect.flatMap(threadLock.held, () => statement)

const underLock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  // SAFETY: WriteLock.step provides TranscriptsLock. check keeps every other service in R on the fiber; save's callback cannot name that remainder.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- See SAFETY above.
  effect as Effect.Effect<A, E, TranscriptsLock>

const encodePart = Schema.encodeSync(Schema.fromJsonString(TurnPart))

const SetupJson = Schema.fromJsonString(SetupRun)

const encodeSetup = Schema.encodeSync(SetupJson)

const decodeSetups = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ run: Schema.NullOr(SetupJson), agentStarted: Schema.BooleanFromBit }),
  ),
)

const encodeEnd = Schema.encodeSync(Schema.fromJsonString(TurnEnd))

const ImagesJson = Schema.fromJsonString(Schema.Array(Image))

export const encodeImages = Schema.encodeSync(ImagesJson)

const ContextJson = Schema.NullOr(Schema.fromJsonString(TurnContext))

const encodeContext = Schema.encodeSync(ContextJson)

const FeedbackJson = Schema.fromJsonString(Schema.Array(FeedbackNote))

const encodeFeedback = Schema.encodeSync(FeedbackJson)

const RanOnRow = Schema.Struct({
  harness: Schema.NullOr(RanOn.fields.harness),
  model: RanOn.fields.model,
})

const ranOnOf = ({ harness, model }: typeof RanOnRow.Type) =>
  harness === null ? {} : { ranOn: { harness, model } }

const TurnRow = Schema.Struct({
  id: Turn.fields.id,
  message: Turn.fields.message,
  images: ImagesJson,
  context: ContextJson,
  feedback: FeedbackJson,
  sentAt: Turn.fields.sentAt,
  ended: Schema.NullOr(Schema.fromJsonString(TurnEnd)),
})

const decodeRanOn = Schema.decodeUnknownEffect(Schema.Array(RanOnRow))

const decodePagedTurns = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...TurnRow.fields, ...RanOnRow.fields, position: Schema.Int })),
)

const decodeParts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ turnId: Schema.String, part: Schema.fromJsonString(TurnPart) })),
)

const decodePastTurns = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...TurnRow.fields,
      unprompted: Schema.BooleanFromBit,
      outlivedByEarlier: Schema.BooleanFromBit,
      isLead: Schema.BooleanFromBit,
    }),
  ),
)

const decodeStates = Schema.decodeUnknownEffect(Schema.Array(TurnStateRow))

export interface TurnChange {
  readonly before: TurnState
  readonly after: TurnState
}

const decodeWaiting = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      turnId: Schema.String,
      position: Schema.Int,
      sentAt: Turn.fields.sentAt,
      part: Schema.fromJsonString(TurnPart),
    }),
  ),
)

const decodeEnds = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      ended: Schema.fromJsonString(TurnEnd),
    }),
  ),
)

export const StoredMessage = Schema.Struct({ ...SentMessage.fields, images: ImagesJson })

const decodeQueued = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...QueuedMessage.fields,
      ...StoredMessage.fields,
      context: Schema.NullOr(Schema.fromJsonString(QueuedContext)),
      feedback: FeedbackJson,
    }),
  ),
)

const decodeEndedTurn = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sentAt: Turn.fields.sentAt,
      ...RanOnRow.fields,
      effort: Schema.NullOr(Thread.fields.effort),
      sandboxProvider: Schema.NullOr(Schema.String),
      toolCalls: Schema.Int,
      failedToolCalls: Schema.Int,
    }),
  ),
)

const decodeUnfinished = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ threadId: Schema.String, turnId: Schema.String })),
)

const decodeCount = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ count: Schema.Int })))

const decodeUnseen = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ since: Schema.Int, unseen: Schema.Int, byOthers: Schema.Int })),
)

const decodeTurnIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))

const decodeMessages = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ message: Schema.String })),
)

const isMessageContext = Schema.is(MessageContext)

const messageContextTags: ReadonlyArray<MessageContext["_tag"]> = [
  "PullRequest",
  "Thread",
  "StartedByLead",
  "AgentMessage",
  "DecisionAnswered",
  "QuestionAnswered",
]

const decodeContexts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ context: ContextJson })),
)

const decodePrompts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ context: ContextJson, unprompted: Schema.BooleanFromBit })),
)

const decodeUserMessages = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ message: Schema.String, feedback: FeedbackJson })),
)

const decodeRunningContexts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ threadId: Schema.String, context: ContextJson })),
)

export interface RunningUpdate {
  readonly threadId: string
  readonly update: Update
}

const decodeEndedContexts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ context: ContextJson, ended: Schema.fromJsonString(TurnEnd) })),
)

export interface EndedUpdate {
  readonly update: Update
  readonly ended: TurnEnd
}

const decodePositions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ first: Schema.NullOr(Schema.Int), last: Schema.NullOr(Schema.Int) }),
  ),
)

export const RECENT_TURNS = 20

const HANDED_OVER_TURNS = 50

interface Published {
  readonly threadId: string
  readonly update: TranscriptUpdate
  readonly reported?: boolean
}

export interface WaitingRequest {
  readonly part: RequestPart
  readonly since: DateTime.Utc
}

type BackgroundActivityByThread = ReadonlyMap<string, BackgroundActivity>

export type WaitingByThread = ReadonlyMap<string, Arr.NonEmptyReadonlyArray<WaitingRequest>>

type UnseenByThread = ReadonlyMap<string, TurnEnd>

export type StartedTurn = typeof TurnStarted.Type & { readonly threadId: string }

export type IdleTurn = Omit<StartingTurn, "id">

const joinConsecutiveAppends = (events: ReadonlyArray<SavedEvent>) => {
  const joined: Array<SavedEvent> = []

  for (const event of events) {
    const previous = joined.at(-1)

    if (
      Predicate.isTagged(event, "PartAppended") &&
      Predicate.isTagged(previous, "PartAppended") &&
      previous.turnId === event.turnId &&
      previous.index === event.index
    )
      joined[joined.length - 1] = PartAppended.make({
        ...previous,
        text: previous.text + event.text,
      })
    else joined.push(event)
  }

  return joined
}

const changesRequest = (update: TranscriptUpdate) =>
  Predicate.isTagged(update, "PartSet") && isRequestPart(update.part)

const answerTakenIn = (event: TranscriptUpdate) =>
  Predicate.isTagged(event, "PartSet") &&
  Predicate.isTagged(event.part, "Steer") &&
  Predicate.isTagged(event.part.context, "QuestionAnswered")
    ? event.part.context.requestId
    : null

const sameEnd = Schema.toEquivalence(TurnEnd)

const startsOrEndsTurn = (update: TranscriptUpdate) =>
  Predicate.isTagged(update, "TurnStarted") || Predicate.isTagged(update, "TurnEnded")

class TurnFailure extends Data.TaggedError("TurnFailure")<{ readonly message: string }> {}

const turnExit = (ending: TurnEnding): Exit.Exit<void, TurnFailure> =>
  Predicate.isTagged(ending, "Done")
    ? Exit.void
    : Predicate.isTagged(ending, "Failed")
      ? Exit.fail(new TurnFailure({ message: ending.reason }))
      : Exit.interrupt()

const stored = storedOr(
  () =>
    new ThreadError({
      message: "Couldn't read or save the Thread's transcript. Try again.",
    }),
)

const queuedAgain = (input: MessageWithContext): QueuedMessage => ({
  ...input,
  feedback: [],
  id: randomUUID(),
})

type SavedEvent = Exclude<HostEvent, AgentStatusesChanged>

type SavedTurnEnded = Extract<SavedEvent, { readonly _tag: "TurnEnded" }>

interface Written<A> {
  readonly decided: A
  readonly written: ReadonlyArray<SavedEvent>
  readonly handedOver?: ReadonlyArray<TranscriptUpdate>
  readonly handedBack?: ReadonlyArray<MessageWithContext>
  readonly endedWhileStopping?: ReadonlyArray<string>
}

interface WrittenStep {
  readonly change: TurnChange
  readonly events: ReadonlyArray<SavedEvent>
  readonly handedOver: ReadonlyArray<TranscriptUpdate>
  readonly handsBackSteers: boolean
}

const mayChangeDoneCalls = (update: TranscriptUpdate, names: ReadonlyArray<string>) =>
  Predicate.isTagged(update, "Snapshot") ||
  Predicate.isTagged(update, "TurnEnded") ||
  (Predicate.isTagged(update, "PartSet") &&
    Predicate.isTagged(update.part, "ToolCall") &&
    update.part.status === "done" &&
    names.includes(update.part.name))

export interface DoneCall {
  readonly turnId: string
  readonly call: typeof ToolCallPart.Type
}

export class Transcripts extends Context.Service<
  Transcripts,
  {
    readonly save: (
      threadId: string,
      events: ReadonlyArray<HostEvent>,
      journal?: SavedThrough,
    ) => Effect.Effect<void, ThreadError>
    readonly watch: (threadId: string) => Stream.Stream<TranscriptUpdate, ThreadError>
    readonly watchDoneCalls: (
      threadId: string,
      names: ReadonlyArray<string>,
    ) => Stream.Stream<ReadonlyArray<DoneCall>, ThreadError>
    readonly read: (
      threadId: string,
      turns?: number,
      before?: string,
    ) => Effect.Effect<Transcript, ThreadError>
    readonly unseenTurns: (
      threadId: string,
      turnId: string,
      session: { readonly harness: AgentHarness; readonly fresh: boolean },
    ) => Effect.Effect<UnseenTurns | null, ThreadError>
    readonly lastSession: (threadId: string) => Effect.Effect<RanOn | null, ThreadError>
    readonly startedTurn: (threadId: string, turnId: string) => Effect.Effect<Turn, ThreadError>
    readonly loadEarlier: (threadId: string, before: string) => Effect.Effect<void, ThreadError>
    readonly advance: (
      threadId: string,
      turnId: string,
      event: TurnEvent,
    ) => Effect.Effect<TurnChange | null, ThreadError>
    readonly advanceThreads: (
      threadIds: ReadonlyArray<string>,
      event: TurnEvent,
    ) => Effect.Effect<void, ThreadError>
    readonly runningTurn: (threadId: string) => Effect.Effect<string | null, ThreadError>
    readonly idle: (threadId: string) => Effect.Effect<boolean, ThreadError>
    readonly owedSubscribers: Effect.Effect<ReadonlyArray<string>, ThreadError>
    readonly owedWork: (threadId: string) => Effect.Effect<OwedWork, ThreadError>
    readonly createThread: <A, E>(
      threadId: string,
      first: IdleTurn | null,
      insert: Effect.Effect<A, E>,
      publish: (saved: A) => Effect.Effect<void>,
    ) => Effect.Effect<A, E | ThreadError>
    readonly startIfIdle: (
      threadId: string,
      turn: IdleTurn,
      record: (turnId: string) => Effect.Effect<void, ThreadError>,
      aheadOfQueued?: boolean,
    ) => Effect.Effect<void, ThreadError>
    readonly runningMessage: (threadId: string) => Effect.Effect<string | null, ThreadError>
    readonly carriesOutMessage: (
      threadId: string,
      turnId: string | null,
    ) => Effect.Effect<boolean, ThreadError>
    readonly lastMessageTurn: (threadId: string) => Effect.Effect<string | null, ThreadError>
    readonly promptedBetween: (
      threadId: string,
      after: DateTime.Utc,
      until: DateTime.Utc,
    ) => Effect.Effect<"user" | "agent" | "backgroundWork" | null, ThreadError>
    readonly userWroteBetween: (
      threadId: string,
      after: DateTime.Utc,
      until: DateTime.Utc,
    ) => Effect.Effect<ReadonlyArray<string>, ThreadError>
    readonly lastMessageOf: (
      threadId: string,
      endedAt: DateTime.Utc,
    ) => Effect.Effect<string | null, ThreadError>
    readonly unfinishedTurns: Effect.Effect<
      ReadonlyArray<{ readonly threadId: string; readonly turnId: string }>,
      ThreadError
    >
    readonly runningUpdates: Effect.Effect<ReadonlyArray<RunningUpdate>, ThreadError>
    readonly lastEndedUpdate: (threadId: string) => Effect.Effect<EndedUpdate | null, ThreadError>
    readonly startOrQueue: (
      threadId: string,
      input: MessageWithContext,
      feedback?: Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadError>,
      messageId?: string,
    ) => Effect.Effect<MessageDelivery, ThreadError>
    readonly answerAsync: (
      threadId: string,
      requestId: string,
      answer: HostAnswer,
    ) => Effect.Effect<QueuedMessage | null, RequestNotWaiting | ThreadError>
    readonly dismissQuestion: (
      threadId: string,
      requestId: string,
    ) => Effect.Effect<void, RequestNotWaiting | ThreadError>
    readonly dismissQuestions: (threadId: string) => Effect.Effect<void, ThreadError>
    readonly cancelQueued: (
      threadId: string,
      queuedId: string,
      restore?: (feedback: ReadonlyArray<FeedbackNote>) => Effect.Effect<void, ThreadError>,
    ) => Effect.Effect<void, QueuedMessageStarted | ThreadError>
    readonly cancelQueuedFrom: (
      threadId: string,
      sender: string,
    ) => Effect.Effect<CanceledFrom, ThreadError>
    readonly sendQueued: (
      threadId: string,
      queuedId: string,
    ) => Effect.Effect<QueuedMessage | null, ThreadBusy | ThreadError>
    readonly returnSteer: (
      threadId: string,
      steer: MessageWithContext,
      returned: { readonly mayHaveArrived: boolean; readonly stoppedTurn: string | null },
    ) => Effect.Effect<void, ThreadError>
    readonly subscribeStarted: Effect.Effect<Stream.Stream<StartedTurn>, never, Scope.Scope>
    readonly subscribeEnded: Effect.Effect<Stream.Stream<string>, never, Scope.Scope>
    readonly subscribeMaybeIdle: Effect.Effect<Stream.Stream<string>, never, Scope.Scope>
    readonly lastEnds: (
      threadIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, TurnEnd>, ThreadError>
    readonly waiting: Stream.Stream<WaitingByThread>
    readonly waitingNow: Effect.Effect<WaitingByThread>
    readonly isWaiting: (threadId: string) => Effect.Effect<boolean>
    readonly waitingRequest: (
      threadId: string,
      requestId: string,
    ) => Effect.Effect<RequestPart | undefined>
    readonly unseen: Stream.Stream<UnseenByThread>
    readonly ended: Stream.Stream<ReadonlyMap<string, TurnEnd>>
    readonly running: Stream.Stream<ReadonlySet<string>>
    readonly runningNow: Effect.Effect<ReadonlySet<string>>
    readonly backgroundActivity: Stream.Stream<BackgroundActivityByThread>
    readonly backgroundActivityNow: Effect.Effect<BackgroundActivityByThread>
    readonly backgroundTasks: (threadId: string) => Effect.Effect<ReadonlyArray<BackgroundTask>>
    readonly markSeen: (threadId: string, endedAt: DateTime.Utc) => Effect.Effect<void, ThreadError>
    readonly markUnseen: (threadId: string) => Effect.Effect<void, ThreadError>
    readonly setStatus: (threadId: string, status: string | null) => Effect.Effect<void>
    readonly turnOver: (threadId: string, turnId: string) => Effect.Effect<void, ThreadError>
    readonly setup: (
      threadId: string,
    ) => Effect.Effect<
      { readonly run: SetupRun | null; readonly agentStarted: boolean } | null,
      ThreadError
    >
    readonly showSetup: (threadId: string, running: SetupRun) => Effect.Effect<void>
    readonly saveSetup: (threadId: string, finished: SetupRun) => Effect.Effect<void, ThreadError>
    readonly dropSetup: (threadId: string) => Effect.Effect<void>
    readonly remove: (
      threadId: string,
      deletes: ReadonlyArray<Statement.Statement<unknown>>,
    ) => Effect.Effect<void, ThreadError>
  }
>()("@glass/server/Transcripts") {
  static readonly layer = Layer.effect(
    Transcripts,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      const writtenText = sql`(
        json_extract(p.part, '$._tag') = 'Text'
        AND trim(json_extract(p.part, '$.text'), char(9, 10, 13, 32)) <> ''
      )`

      const writtenByUser = (context: Statement.Fragment) => sql`(
        ${context} IS NULL
        OR json_extract(${context}, '$._tag') IN ${sql.in(["PullRequest", "Thread"])}
      )`

      const sentBetween = (threadId: string, after: DateTime.Utc, until: DateTime.Utc) => sql`
        t.thread_id = ${threadId}
        AND t.sent_at > ${DateTime.formatIso(after)}
        AND t.sent_at <= ${DateTime.formatIso(until)}
      `

      const messageStarted = sql`(
        t.unprompted = 0 AND (
          t.context IS NULL
          OR json_extract(t.context, '$._tag') IN ${sql.in(messageContextTags)}
        )
      )`

      const messageReached = sql`(
        ${messageStarted}
        OR EXISTS (
          SELECT 1 FROM thread_turn_part p
          WHERE p.turn_id = t.id AND json_extract(p.part, '$._tag') = 'Steer'
        )
      )`

      const replied = sql`EXISTS (SELECT 1 FROM thread_turn_part p WHERE p.turn_id = t.id)`

      const agentAnswered = sql`(json_extract(t.ended, '$.ending._tag') IS 'Done' OR ${replied})`

      const lastTurnWhere = (threadId: string, condition: Statement.Fragment) => sql`
        SELECT t.rowid FROM thread_turn t
        WHERE t.thread_id = ${threadId} AND ${condition}
        ORDER BY t.rowid DESC LIMIT 1
      `

      const published = yield* PubSub.unbounded<Published>()
      const withThread = threadLock.exclusive
      const statuses = new Map<string, string>()
      const runningSetups = new Map<string, SetupRun>()
      const agentStatuses = new Map<string, AgentStatusesChanged>()
      const activityByThread = yield* SubscriptionRef.make<BackgroundActivityByThread>(new Map())

      const setBackgroundActivity = (threadId: string, activity: BackgroundActivity | null) =>
        SubscriptionRef.updateSome(activityByThread, (current) => {
          if ((current.get(threadId) ?? null) === activity) return Option.none()

          const next = new Map(current)

          if (activity === null) next.delete(threadId)
          else next.set(threadId, activity)

          return Option.some(next)
        })

      const setAgentStatuses = (threadId: string, shown: AgentStatusesChanged) =>
        withThread(
          threadId,
          Effect.suspend(() => {
            const activity = backgroundActivityOf(shown)
            const cleared = shown.agentStatuses.length === 0 && activity === null

            if (cleared && !agentStatuses.has(threadId)) return Effect.void

            if (cleared) agentStatuses.delete(threadId)
            else agentStatuses.set(threadId, shown)

            return setBackgroundActivity(threadId, activity).pipe(
              Effect.andThen(PubSub.publish(published, { threadId, update: shown })),
            )
          }),
        )

      const waitingParts = (threadId?: string) =>
        sql`
          SELECT t.thread_id AS threadId, p.turn_id AS turnId, p.position AS position,
            t.sent_at AS sentAt, p.part AS part
          FROM thread_turn_part p JOIN thread_turn t ON t.id = p.turn_id
          WHERE ${sql.and([
            ...(threadId === undefined ? [] : [sql`t.thread_id = ${threadId}`]),
            `p.rowid IN (
              SELECT rowid FROM thread_turn_part
              WHERE turn_id IN (SELECT id FROM thread_turn WHERE ended IS NULL)
              UNION ALL
              SELECT rowid FROM thread_turn_part
              WHERE json_extract(part, '$.async') = 1 AND json_extract(part, '$.status') = 'waiting'
            )`,
            sql`json_extract(p.part, '$._tag') IN ${sql.in(requestPartTags)}`,
            "json_extract(p.part, '$.status') = 'waiting'",
          ])}
          ORDER BY t.rowid, p.position
        `.pipe(
          Effect.flatMap(decodeWaiting),
          Effect.map((rows) =>
            rows.flatMap(({ part, ...row }) => (isWaiting(part) ? [{ ...row, part }] : [])),
          ),
        )

      const seeded = yield* waitingParts().pipe(
        Effect.catch((cause) =>
          warn("Couldn't read the waiting requests", cause).pipe(Effect.as([])),
        ),
      )

      const waiting = yield* SubscriptionRef.make<WaitingByThread>(
        new Map(
          Object.entries(Arr.groupBy(seeded, ({ threadId }) => threadId)).map(
            ([threadId, rows]) =>
              [threadId, Arr.map(rows, ({ part, sentAt }) => ({ part, since: sentAt }))] as const,
          ),
        ),
      )

      const markWaiting = Effect.fnUntraced(function* (
        threadId: string,
        parts: ReadonlyArray<RequestPart>,
      ) {
        const now = yield* DateTime.now

        yield* SubscriptionRef.update(waiting, (current) => {
          const before = current.get(threadId) ?? []

          const requests = parts.map((part) => ({
            part,
            since:
              before.find((request) => request.part.requestId === part.requestId)?.since ?? now,
          }))

          const next = new Map(current)

          if (Arr.isReadonlyArrayNonEmpty(requests)) next.set(threadId, requests)
          else next.delete(threadId)

          return next
        })
      })

      const silentLeadUpdate = sql`(
        json_extract(t.context, '$._tag') IS 'Update'
        AND json_extract(t.ended, '$.ending._tag') IS 'Done'
        AND EXISTS (SELECT 1 FROM lead WHERE lead.thread_id = t.thread_id)
        AND NOT EXISTS (
          SELECT 1 FROM thread_turn_part p WHERE p.turn_id = t.id AND ${writtenText}
        )
      )`

      const lastEnds = (
        conditions: ReadonlyArray<string | Statement.Fragment>,
        among: string | Statement.Fragment = "1",
      ) =>
        sql`
          SELECT a.id AS threadId, t.ended AS ended
          FROM (
            SELECT id, turn_seen_at FROM thread
            UNION ALL SELECT id, turn_seen_at FROM global_chat_session WHERE ended_at IS NULL
          ) a
          JOIN thread_turn t ON t.rowid = (
            SELECT t.rowid FROM thread_turn t
            WHERE ${sql.and([sql`t.thread_id = a.id`, among])}
            ORDER BY t.rowid DESC LIMIT 1
          )
          WHERE ${sql.and(["t.ended IS NOT NULL", ...conditions])}
        `.pipe(Effect.flatMap(decodeEnds))

      const unseenEnds = (threadId?: string) =>
        lastEnds(
          threadId === undefined ? [] : [sql`a.id = ${threadId}`],
          sql`(
            t.ended IS NULL
            OR a.turn_seen_at IS NULL
            OR json_extract(t.ended, '$.at') > a.turn_seen_at
          ) AND (
            json_extract(t.ended, '$.ending._tag') = 'Done'
            OR t.rowid = (SELECT MAX(rowid) FROM thread_turn WHERE thread_id = a.id)
          ) AND NOT ${silentLeadUpdate}`,
        )

      const unseen = yield* SubscriptionRef.make<UnseenByThread>(
        new Map(
          (yield* unseenEnds().pipe(
            Effect.catch((cause) =>
              warn("Couldn't read the unseen Turns", cause).pipe(Effect.as([])),
            ),
          )).map(({ threadId, ended }) => [threadId, ended] as const),
        ),
      )

      const setUnseen = (threadId: string, end: TurnEnd | undefined) =>
        SubscriptionRef.updateSome(unseen, (current) => {
          const before = current.get(threadId)

          if (before === undefined ? end === undefined : end !== undefined && sameEnd(before, end))
            return Option.none()

          const next = new Map(current)

          if (end === undefined) next.delete(threadId)
          else next.set(threadId, end)

          return Option.some(next)
        })

      const lastEnded = yield* SubscriptionRef.make<ReadonlyMap<string, TurnEnd>>(
        new Map(
          (yield* lastEnds([]).pipe(
            Effect.catch((cause) =>
              warn("Couldn't read how Turns ended", cause).pipe(Effect.as([])),
            ),
          )).map(({ threadId, ended }) => [threadId, ended] as const),
        ),
      )

      const setLastEnded = (threadId: string, ended: TurnEnd | undefined) =>
        SubscriptionRef.update(lastEnded, (current) => {
          const next = new Map(current)

          if (ended === undefined) next.delete(threadId)
          else next.set(threadId, ended)

          return next
        })

      const runningThreads = yield* SubscriptionRef.make<ReadonlySet<string>>(
        new Set(
          (yield* sql`SELECT DISTINCT thread_id AS id FROM thread_turn WHERE ended IS NULL`.pipe(
            Effect.flatMap(decodeTurnIds),
            Effect.catch((cause) =>
              warn("Couldn't read the running Turns", cause).pipe(Effect.as([])),
            ),
          )).map(({ id }) => id),
        ),
      )

      const setRunning = (threadId: string, isRunning: boolean) =>
        SubscriptionRef.updateSome(runningThreads, (current) => {
          if (current.has(threadId) === isRunning) return Option.none()

          const next = new Set(current)

          if (isRunning) next.add(threadId)
          else next.delete(threadId)

          return Option.some(next)
        })

      const insertTurn = (
        threadId: string,
        { turnId, ranOn, message, images, context, feedback, sentAt }: typeof TurnStarted.Type,
        unprompted = false,
      ) =>
        writing(
          sql`INSERT INTO thread_turn ${sql.insert({
            id: turnId,
            thread_id: threadId,
            harness: ranOn?.harness ?? null,
            model: ranOn?.model ?? null,
            message,
            images: encodeImages(images),
            context: encodeContext(context),
            feedback: encodeFeedback(feedback),
            sent_at: DateTime.formatIso(sentAt),
            phase: unprompted ? "delivered" : "sent",
            unprompted: unprompted ? 1 : 0,
          })}`,
        )

      const threadRunsOn = (threadId: string) =>
        sql`
          SELECT harness, model FROM thread WHERE id = ${threadId}
          UNION ALL
          SELECT 'pi', g.model FROM global_chat g JOIN global_chat_session s
          WHERE s.id = ${threadId}
        `.pipe(
          Effect.flatMap(decodeRanOn),
          Effect.map(([found]) => (found === undefined ? {} : ranOnOf(found))),
        )

      const lastRanOn = (threadId: string, condition: Statement.Fragment) =>
        sql`
          SELECT harness, model FROM thread_turn WHERE rowid = (${lastTurnWhere(threadId, condition)})
        `.pipe(
          Effect.flatMap(decodeRanOn),
          Effect.map(([last]) => last && ranOnOf(last)),
        )

      const sessionRunsOn = (threadId: string) =>
        lastRanOn(threadId, agentAnswered).pipe(
          Effect.flatMap((last) =>
            last === undefined ? threadRunsOn(threadId) : Effect.succeed(last),
          ),
        )

      const states = (threadId: string, which: Statement.Fragment) =>
        sql`
          SELECT id, phase, ended, host_ended AS hostEnded FROM thread_turn
          WHERE thread_id = ${threadId} AND ${which}
        `.pipe(Effect.flatMap(decodeStates))

      const stateOfTurn = (threadId: string, turnId: string) =>
        states(threadId, sql`id = ${turnId}`).pipe(
          Effect.map(([row]) => (row === undefined ? null : stateOf(row))),
        )

      const runningTurn = (threadId: string) =>
        states(threadId, sql`ended IS NULL`).pipe(Effect.map(([turn]) => turn?.id ?? null))

      const setPart = (turnId: string, index: number, part: TurnPart) =>
        writing(
          sql`
            INSERT INTO thread_turn_part (turn_id, position, part)
            VALUES (${turnId}, ${index}, ${encodePart(part)})
            ON CONFLICT (turn_id, position) DO UPDATE SET part = excluded.part
          `,
        )

      const turnParts = (turnId: string) =>
        sql`
          SELECT turn_id AS turnId, part FROM thread_turn_part
          WHERE turn_id = ${turnId} ORDER BY position
        `.pipe(
          Effect.flatMap(decodeParts),
          Effect.map((rows) => rows.map(({ part }) => part)),
        )

      const persistState = (turnId: string, state: TurnState) =>
        writing(
          sql`
            UPDATE thread_turn SET ${sql.update(
              state.phase === "ended"
                ? {
                    phase: null,
                    ended: encodeEnd(state.ended),
                    host_ended: state.hostEnded ? 1 : 0,
                  }
                : { phase: state.phase, ended: null },
            )}
            WHERE id = ${turnId}
          `,
        )

      const recordRanOn = (turnId: string, ranOn: RanOn) =>
        writing(
          sql`
            UPDATE thread_turn SET ${sql.update(ranOn)}
            WHERE id = ${turnId} AND (harness, model) IS NOT (${ranOn.harness}, ${ranOn.model})
            RETURNING id
          `,
        ).pipe(Effect.map((changed) => changed.map(() => TurnHandedOver.make({ turnId, ranOn }))))

      const writeStep = Effect.fnUntraced(function* (
        threadId: string,
        turnId: string,
        event: TurnEvent,
      ) {
        const before = yield* stateOfTurn(threadId, turnId)

        if (before === null) return null

        const { state: after, effect } = stepTurn(before, event, yield* DateTime.now)

        const unchanged: WrittenStep = {
          change: { before, after },
          events: [],
          handedOver: [],
          handsBackSteers: false,
        }

        if (after === before) return unchanged

        yield* persistState(turnId, after)

        const written = {
          ...unchanged,
          handedOver: event.type === "handOver" ? yield* recordRanOn(turnId, event.ranOn) : [],
          handsBackSteers: effect === "handBackSteers",
        }

        if (after.phase !== "ended" || written.handsBackSteers) return written

        const events =
          effect === "closeParts"
            ? endTurnEvents(turnId, yield* turnParts(turnId), after.ended)
            : [TurnEnded.make({ turnId, ended: after.ended })]

        for (const closed of events)
          if (Predicate.isTagged(closed, "PartSet"))
            yield* setPart(turnId, closed.index, closed.part)

        return { ...written, events }
      })

      const whenTakesParts = (
        threadId: string,
        turnId: string,
        write: Effect.Effect<ReadonlyArray<SavedEvent>, StorageCause, TranscriptsLock>,
      ) =>
        stateOfTurn(threadId, turnId).pipe(
          Effect.flatMap((state) =>
            state !== null && takesParts(state) ? write : Effect.succeed([]),
          ),
        )

      const dequeueAnswer = (threadId: string, requestId: string) =>
        writing(
          sql`
            DELETE FROM thread_queued_message
            WHERE thread_id = ${threadId}
              AND json_extract(context, '$._tag') = 'QuestionAnswered'
              AND json_extract(context, '$.requestId') = ${requestId}
          `,
        )

      const toolCallPart = (toolCallId: string) => sql`
        json_extract(part, '$._tag') = 'ToolCall'
          AND json_extract(part, '$.toolCallId') = ${toolCallId}
      `

      const writeApplied = (threadId: string, event: Exclude<SavedEvent, SavedTurnEnded>) =>
        Match.value(event).pipe(
          Match.withReturnType<
            Effect.Effect<ReadonlyArray<SavedEvent>, StorageCause, TranscriptsLock>
          >(),
          Match.tagsExhaustive({
            TurnStarted: (started) =>
              Effect.gen(function* () {
                if ((yield* stateOfTurn(threadId, started.turnId)) !== null) return []

                const running = yield* runningTurn(threadId)

                const displaced =
                  running === null
                    ? null
                    : yield* writeStep(threadId, running, { type: "displaced" })

                const saved = TurnStarted.make({ ...started, ...(yield* sessionRunsOn(threadId)) })

                yield* insertTurn(threadId, saved, true)

                return [...(displaced?.events ?? []), saved]
              }),
            PartSet: (set) => {
              const answered = answerTakenIn(set)

              return whenTakesParts(
                threadId,
                set.turnId,
                setPart(set.turnId, set.index, set.part).pipe(
                  Effect.andThen(
                    answered === null ? Effect.void : dequeueAnswer(threadId, answered),
                  ),
                  Effect.as([event]),
                ),
              )
            },
            PartAppended: ({ turnId, index, text }) =>
              writing(
                sql`
                  UPDATE thread_turn_part
                  SET part = json_set(part, '$.text', json_extract(part, '$.text') || ${text})
                  WHERE turn_id = ${turnId}
                    AND position = ${index}
                    AND EXISTS (
                      SELECT 1 FROM thread_turn
                      WHERE id = ${turnId}
                        AND thread_id = ${threadId}
                        AND (ended IS NULL OR json_extract(ended, '$.ending._tag') != 'Failed')
                    )
                  RETURNING turn_id
                `,
              ).pipe(Effect.map((rows) => (rows.length > 0 ? [event] : []))),
            ToolCallStatusSet: ({ toolCallId, status }) =>
              Effect.gen(function* () {
                const owners = (yield* states(
                  threadId,
                  sql`EXISTS (
                    SELECT 1 FROM thread_turn_part
                    WHERE turn_id = thread_turn.id AND ${toolCallPart(toolCallId)}
                  )`,
                )).filter((row) => takesParts(stateOf(row)))

                if (owners.length === 0) return []

                yield* writing(
                  sql`
                    UPDATE thread_turn_part SET part = json_set(part, '$.status', ${status})
                    WHERE ${toolCallPart(toolCallId)}
                      AND ${sql.in(
                        "turn_id",
                        owners.map(({ id }) => id),
                      )}
                  `,
                )

                return [event]
              }),
          }),
        )

      const writeEnded = (threadId: string, reported: SavedTurnEnded) =>
        writeStep(threadId, reported.turnId, { type: "hostEnded", ended: reported.ended }).pipe(
          Effect.map((written) => ({
            saved: written !== null && written.events.length > 0 ? [reported] : [],
            handedBack: written?.handsBackSteers === true ? (reported.steersNotTakenIn ?? []) : [],
            whileStopping: written?.change.before.phase === "stopping",
          })),
        )

      const queued = (threadId: string) =>
        sql`
          SELECT id, message, images, context, feedback FROM thread_queued_message
          WHERE thread_id = ${threadId} ORDER BY position
        `.pipe(Effect.flatMap(decodeQueued))

      const queuedChanged = (threadId: string) =>
        queued(threadId).pipe(
          Effect.map((current) => QueuedMessagesChanged.make({ queued: current })),
        )

      const insertQueued = (threadId: string, position: number, input: QueuedMessage) =>
        writing(
          sql`INSERT INTO thread_queued_message ${sql.insert({
            id: input.id,
            thread_id: threadId,
            position,
            message: input.message,
            images: encodeImages(input.images),
            context: encodeContext(input.context),
            feedback: encodeFeedback(input.feedback),
          })}`,
        )

      const queuedPositions = (threadId: string) =>
        sql`
          SELECT MIN(position) AS first, MAX(position) AS last
          FROM thread_queued_message WHERE thread_id = ${threadId}
        `.pipe(
          Effect.flatMap(decodePositions),
          Effect.map(([found]) => ({ first: found?.first ?? 0, last: found?.last ?? 0 })),
        )

      const execute = Effect.fnUntraced(function* (
        threadId: string,
        writes: ReadonlyArray<ThreadWrite>,
      ) {
        const started: Array<TranscriptUpdate> = []

        for (const write of writes)
          switch (write.type) {
            case "startTurn": {
              const event = TurnStarted.make({
                turnId: write.message.id,
                ...(yield* threadRunsOn(threadId)),
                message: write.message.message,
                images: write.message.images,
                context: write.message.context,
                feedback: write.message.feedback,
                sentAt: yield* DateTime.now,
              })

              yield* insertTurn(threadId, event)
              started.push(event)
              break
            }

            case "enqueue":
              yield* insertQueued(
                threadId,
                (yield* queuedPositions(threadId)).last + 1,
                write.message,
              )
              break
            case "prepend": {
              const start = (yield* queuedPositions(threadId)).first - write.messages.length

              yield* Effect.forEach(
                write.messages,
                (message, index) => insertQueued(threadId, start + index, message),
                { concurrency: 1, discard: true },
              )
              break
            }

            case "dequeue":
              yield* writing(sql`DELETE FROM thread_queued_message WHERE id = ${write.queuedId}`)
              break
          }

        return writes.some(({ type }) => type !== "startTurn")
          ? [yield* queuedChanged(threadId), ...started]
          : started
      })

      const thread = Effect.fnUntraced(function* (threadId: string) {
        return {
          running: yield* runningTurn(threadId),
          queued: yield* queued(threadId),
        } satisfies ThreadState
      })

      const step = Effect.fnUntraced(function* (threadId: string, event: ThreadEvent) {
        const { outcome, writes } = stepThread(yield* thread(threadId), event)

        return { outcome, updates: yield* execute(threadId, writes) }
      })

      const idsIn = (ids: Statement.Statement<unknown>) =>
        ids.pipe(
          Effect.flatMap(decodeTurnIds),
          Effect.map((rows) => rows.map(({ id }) => id)),
        )

      const stillGoing = sql`NOT EXISTS (
        SELECT 1 FROM thread a
        WHERE a.id = t.thread_id AND (a.removing = 1 OR t.sent_at <= a.settled_at)
      )`

      const isUpdate = sql`json_extract(t.context, '$._tag') = 'Update'`

      const neverReachedAgent = sql`(
        json_extract(t.ended, '$.ending._tag') = 'Interrupted'
        OR json_extract(t.ended, '$.ending.undelivered')
      )`

      const owedWorkOf = Effect.fnUntraced(function* (threadId: string) {
        const isLead = sql`EXISTS (SELECT 1 FROM lead WHERE thread_id = ${threadId})`

        const sinceLastUpdate = yield* sql`
          SELECT id, message, context, feedback, sent_at AS sentAt, ended, unprompted,
            ${isLead} AS isLead,
            CASE WHEN ${neverReachedAgent} AND ${isUpdate} THEN EXISTS (
              SELECT 1 FROM thread_turn earlier
              WHERE earlier.thread_id = ${threadId} AND earlier.rowid < t.rowid
                AND json_extract(earlier.ended, '$.at') > t.sent_at
            ) ELSE 0 END AS outlivedByEarlier,
            CASE
              WHEN ${neverReachedAgent} AND ${isUpdate} THEN images
              WHEN json_extract(ended, '$.ending._tag') IN ('CutOff', 'Interrupted') AND ${isLead}
                THEN images
              ELSE '[]'
            END AS images
          FROM thread_turn t
          WHERE t.thread_id = ${threadId} AND ${stillGoing}
            AND t.rowid >= COALESCE(
              (${lastTurnWhere(threadId, isUpdate)}),
              (${lastTurnWhere(threadId, sql`t.unprompted = 0 AND ${saidDirectlySql(sql, sql`t.context`)} AND json_extract(t.ended, '$.ending.undelivered') IS NULL`)}),
              0
            )
          ORDER BY t.rowid
        `.pipe(Effect.flatMap(decodePastTurns))

        return owedWork(sinceLastUpdate, sinceLastUpdate[0]?.isLead ?? false)
      })

      const leadsToWake = idsIn(sql`SELECT thread_id AS id FROM lead ORDER BY thread_id`).pipe(
        Effect.flatMap((leads) =>
          Effect.filter(
            leads,
            (id) => owedWorkOf(id).pipe(Effect.map(({ due }) => due === "aheadOfQueued")),
            { concurrency: 1 },
          ),
        ),
      )

      const changeSeen = <A, E>(threadId: string, write: Effect.Effect<A, E>) =>
        threadLock.step(threadId, {
          check: Effect.void,
          save: () => write.pipe(writing, Effect.andThen(unseenEnds(threadId))),
          apply: (_, [end]) => setUnseen(threadId, end?.ended),
        })

      const undeliveredTo = idsIn(sql`
        SELECT DISTINCT t.thread_id AS id FROM thread_turn t
        JOIN thread subscriber ON subscriber.id = t.thread_id
        WHERE ${neverReachedAgent} AND ${isUpdate} AND ${stillGoing}
          AND NOT EXISTS (
            SELECT 1 FROM thread_turn later
            WHERE later.thread_id = t.thread_id
              AND later.rowid > t.rowid
              AND json_extract(later.context, '$._tag') = 'Update'
          )
        ORDER BY t.rowid
      `)

      const mirrorsAfter = (threadId: string, updates: ReadonlyArray<TranscriptUpdate>) =>
        Effect.gen(function* () {
          const turn = updates.some(startsOrEndsTurn)

          return {
            waiting: updates.some(changesRequest)
              ? (yield* waitingParts(threadId)).map(({ part }) => part)
              : undefined,
            unseen: turn ? (yield* unseenEnds(threadId))[0]?.ended : undefined,
            ended: turn ? (yield* lastEnds([sql`a.id = ${threadId}`]))[0]?.ended : undefined,
            running: turn ? (yield* runningTurn(threadId)) !== null : undefined,
          }
        })

      const changeWith = <A, E, R>(
        threadId: string,
        effect: Effect.Effect<
          readonly [A, ReadonlyArray<TranscriptUpdate>, ReadonlyArray<AgentEvent>?],
          E,
          R
        >,
        beforePublish?: (decided: A) => Effect.Effect<void>,
      ) =>
        threadLock.step(threadId, {
          check: Effect.asVoid(Effect.context<Exclude<R, TranscriptsLock>>()),
          save: () =>
            underLock(
              effect.pipe(
                Effect.flatMap(([decided, decidedUpdates, reported = []]) => {
                  const updates: ReadonlyArray<TranscriptUpdate> = [...reported, ...decidedUpdates]

                  return Effect.map(mirrorsAfter(threadId, updates), (mirrors) => ({
                    decided,
                    updates,
                    reported: reported.length,
                    mirrors,
                  }))
                }),
                sql.withTransaction,
              ),
            ),
          apply: (_checked, { decided, updates, reported, mirrors }) =>
            Effect.gen(function* () {
              if (mirrors.waiting !== undefined) yield* markWaiting(threadId, mirrors.waiting)

              if (mirrors.running !== undefined) {
                yield* setUnseen(threadId, mirrors.unseen)
                yield* setLastEnded(threadId, mirrors.ended)
                yield* setRunning(threadId, mirrors.running)
              }

              if (beforePublish) yield* beforePublish(decided)

              yield* PubSub.publishAll(
                published,
                updates.map((update, index) => ({
                  threadId,
                  update,
                  reported: index < reported,
                })),
              )

              return decided
            }),
        })

      const change = <E, R>(
        threadId: string,
        effect: Effect.Effect<ReadonlyArray<TranscriptUpdate>, E, R>,
      ) =>
        changeWith(
          threadId,
          Effect.map(effect, (updates) => [undefined, updates] as const),
        )

      const recordTurn = Effect.fnUntraced(function* (
        threadId: string,
        { turnId, ended: { at, ending } }: typeof TurnEnded.Type,
      ) {
        const [turn] = yield* sql`
          SELECT
            t.sent_at AS sentAt, t.harness, t.model, a.effort, a.sandbox_provider AS sandboxProvider,
            COUNT(p.turn_id) AS toolCalls,
            COUNT(CASE json_extract(p.part, '$.status') WHEN 'failed' THEN 1 END) AS failedToolCalls
          FROM thread_turn t
          LEFT JOIN thread a ON a.id = t.thread_id
          LEFT JOIN thread_turn_part p
            ON p.turn_id = t.id AND json_extract(p.part, '$._tag') = 'ToolCall'
          WHERE t.id = ${turnId}
          GROUP BY t.id
        `.pipe(Effect.flatMap(decodeEndedTurn))

        if (turn === undefined) return

        yield* recordUnit("Turn", {
          startedAt: turn.sentAt,
          endedAt: at,
          exit: turnExit(ending),
          fields: {
            thread_id: threadId,
            turn_id: turnId,
            ending: ending._tag,
            harness: turn.harness,
            model: turn.model,
            effort: turn.effort,
            sandbox_provider: turn.sandboxProvider,
            tool_calls: turn.toolCalls,
            failed_tool_calls: turn.failedToolCalls,
          },
        })
      })

      const settle = <A>(
        threadId: string,
        write: Effect.Effect<Written<A>, StorageCause, TranscriptsLock>,
        journal?: SavedThrough,
      ) =>
        changeWith(
          threadId,
          Effect.gen(function* () {
            if (journal !== undefined)
              yield* writing(
                Effect.all(
                  [
                    sql`
                      UPDATE thread SET journal_host = ${journal.host}, journal_saved = ${journal.through}
                      WHERE id = ${threadId}
                    `,
                    sql`
                      UPDATE global_chat_session
                      SET journal_host = ${journal.host}, journal_saved = ${journal.through}
                      WHERE id = ${threadId}
                    `,
                  ],
                  { concurrency: 1, discard: true },
                ),
              )

            const {
              decided,
              written,
              handedOver = [],
              handedBack = [],
              endedWhileStopping = [],
            } = yield* write

            const ended = written.filter((event) => Predicate.isTagged(event, "TurnEnded"))

            const next = yield* Effect.forEach(
              ended,
              ({ turnId, ended: { ending }, steersNotTakenIn = [] }) =>
                step(threadId, {
                  type: "turnEnded",
                  ending,
                  requeued: steersNotTakenIn.map(queuedAgain),
                  whileStopping: endedWhileStopping.includes(turnId),
                }),
              { concurrency: 1 },
            )

            const missing = toRequeue(handedBack)

            const requeued =
              missing.length === 0
                ? []
                : yield* execute(threadId, [
                    { type: "prepend", messages: missing.map(queuedAgain) },
                  ])

            const tookAnswer = written.some((event) => answerTakenIn(event) !== null)
              ? [yield* queuedChanged(threadId)]
              : []

            const reported = written.map((event) =>
              Predicate.isTagged(event, "TurnEnded")
                ? TurnEnded.make({ turnId: event.turnId, ended: event.ended })
                : event,
            )

            const nextUpdates = [
              ...handedOver,
              ...tookAnswer,
              ...next.flatMap(({ updates }) => updates),
              ...requeued,
            ]

            return [[decided, ended] as const, nextUpdates, reported] as const
          }),
        ).pipe(
          stored("save a transcript"),
          Effect.flatMap(([decided, ended]) =>
            Effect.forEach(ended, (event) => recordTurn(threadId, event), {
              concurrency: 1,
              discard: true,
            }).pipe(
              Effect.catch((cause) => warn("Couldn't describe an ended Turn", cause)),
              Effect.as(decided),
            ),
          ),
        )

      const save = (
        threadId: string,
        hostEvents: ReadonlyArray<HostEvent>,
        journal?: SavedThrough,
      ) => {
        const events = hostEvents.filter(
          (event): event is SavedEvent => !Predicate.isTagged(event, "AgentStatusesChanged"),
        )

        const shown = hostEvents.findLast((event) =>
          Predicate.isTagged(event, "AgentStatusesChanged"),
        )

        return settle(
          threadId,
          Effect.gen(function* () {
            const written: Array<SavedEvent> = []
            const handedBack: Array<MessageWithContext> = []
            const endedWhileStopping: Array<string> = []

            for (const event of joinConsecutiveAppends(events)) {
              if (!Predicate.isTagged(event, "TurnEnded")) {
                written.push(...(yield* writeApplied(threadId, event)))
                continue
              }

              const ended = yield* writeEnded(threadId, event)
              written.push(...ended.saved)
              handedBack.push(...ended.handedBack)

              if (ended.whileStopping) endedWhileStopping.push(event.turnId)
            }

            return { decided: undefined, written, handedBack, endedWhileStopping }
          }),
          journal,
        ).pipe(
          Effect.andThen(shown === undefined ? Effect.void : setAgentStatuses(threadId, shown)),
        )
      }

      const advance = (threadId: string, turnId: string, event: TurnEvent) =>
        settle(
          threadId,
          writeStep(threadId, turnId, event).pipe(
            Effect.map((written) => ({
              decided: written,
              written: written?.events ?? [],
              handedOver: written?.handedOver ?? [],
            })),
          ),
        ).pipe(Effect.map((written) => written?.change ?? null))

      const openQuestions = (threadId: string) =>
        waitingParts(threadId).pipe(
          Effect.map((rows) =>
            rows.flatMap(({ turnId, position, part }) =>
              Predicate.isTagged(part, "Question") && isAsync(part)
                ? [{ turnId, position, part }]
                : [],
            ),
          ),
        )

      const openQuestion = (threadId: string, requestId: string) =>
        openQuestions(threadId).pipe(
          Effect.flatMap((open) =>
            Effect.fromNullishOr(open.find(({ part }) => part.requestId === requestId)),
          ),
          Effect.catchTag("NoSuchElementError", () => new RequestNotWaiting()),
        )

      const closeQuestion = (
        { turnId, position }: { readonly turnId: string; readonly position: number },
        part: RequestPart,
      ) =>
        setPart(turnId, position, part).pipe(
          Effect.as(PartSet.make({ turnId, index: position, part })),
        )

      const pagedTurns = sql`
        SELECT rowid AS position, id, harness, model, message, images, context, feedback, sent_at AS sentAt, ended
        FROM thread_turn
      `

      const turnsBefore = Effect.fnUntraced(function* (
        threadId: string,
        limit: number,
        before?: string,
      ) {
        const latestFirst = yield* decodePagedTurns(
          yield* sql`
            ${pagedTurns}
            WHERE ${sql.and([
              sql`thread_id = ${threadId}`,
              ...(before === undefined
                ? []
                : [
                    sql`rowid < (SELECT rowid FROM thread_turn WHERE id = ${before} AND thread_id = ${threadId})`,
                  ]),
            ])}
            ORDER BY rowid DESC LIMIT ${limit}
          `,
        )

        return latestFirst.toReversed()
      })

      const wholeRowsBefore = Effect.fnUntraced(function* (threadId: string, before?: string) {
        const turns = yield* turnsBefore(threadId, RECENT_TURNS, before)

        while (turns[0] !== undefined && startedOnItsOwn(turns[0])) {
          const [previous] = yield* turnsBefore(threadId, 1, turns[0].id)

          if (previous === undefined) break
          turns.unshift(previous)
        }

        return turns
      })

      const pageOf = Effect.fnUntraced(function* (
        threadId: string,
        turns: Readonly<Effect.Success<ReturnType<typeof turnsBefore>>>,
      ) {
        const first = turns[0]

        if (first === undefined) return { turns: [], earlierTurns: 0 }

        const parts = yield* decodeParts(
          yield* sql`
            SELECT turn_id AS turnId, part FROM thread_turn_part
            WHERE ${sql.in(
              "turn_id",
              turns.map(({ id }) => id),
            )}
            ORDER BY turn_id, position
          `,
        )

        const [earlier] = yield* decodeCount(
          yield* sql`
            SELECT COUNT(*) AS count FROM thread_turn
            WHERE thread_id = ${threadId} AND rowid < ${first.position}
          `,
        )

        const byTurn = Map.groupBy(parts, ({ turnId }) => turnId)

        return {
          turns: turns.map(({ position: _position, harness, model, ...turn }) => ({
            ...turn,
            ...ranOnOf({ harness, model }),
            parts: (byTurn.get(turn.id) ?? []).map(({ part }) => part),
          })),
          earlierTurns: earlier?.count ?? 0,
        }
      })

      const unseenTurns = Effect.fnUntraced(function* (
        threadId: string,
        turnId: string,
        { harness, fresh }: { readonly harness: AgentHarness; readonly fresh: boolean },
      ) {
        const earlier = sql`t.rowid < (SELECT rowid FROM thread_turn WHERE id = ${turnId})`

        const since = fresh
          ? sql`0`
          : sql`COALESCE((${lastTurnWhere(threadId, sql`${earlier} AND t.harness = ${harness} AND ${replied} AND t.message NOT LIKE '/%'`)}), 0)`

        const [found] = yield* sql`
          SELECT ${since} AS since, COUNT(*) AS unseen,
            COUNT(CASE WHEN t.harness <> ${harness} THEN 1 END) AS byOthers
          FROM thread_turn t
          WHERE t.thread_id = ${threadId} AND ${earlier} AND t.rowid > ${since}
        `.pipe(Effect.flatMap(decodeUnseen))

        if (found === undefined || (found.byOthers === 0 && !fresh)) return null

        const { turns } = yield* pageOf(
          threadId,
          yield* turnsBefore(threadId, Math.min(found.unseen, HANDED_OVER_TURNS), turnId),
        )

        if (!Arr.isReadonlyArrayNonEmpty(turns)) return null

        const missed = { turns, earlier: found.unseen - turns.length, current: turnId }

        if (found.since > 0) return { ...missed, first: null }

        const [opening, next] = yield* sql`
          ${pagedTurns} WHERE thread_id = ${threadId} ORDER BY rowid LIMIT 2
        `.pipe(Effect.flatMap(decodePagedTurns))

        const [first] = (yield* pageOf(threadId, opening === undefined ? [] : [opening])).turns

        return {
          ...missed,
          first: first === undefined ? null : { turn: first, next: next?.id ?? turnId },
        }
      })

      const turnWithId = (threadId: string, turnId: string) =>
        withThread(
          threadId,
          sql`${pagedTurns} WHERE thread_id = ${threadId} AND id = ${turnId}`.pipe(
            Effect.flatMap(decodePagedTurns),
            Effect.flatMap((rows) => pageOf(threadId, rows)),
            Effect.map(({ turns }) => turns),
          ),
        ).pipe(stored("read a Turn"))

      const savedSetup = (threadId: string) =>
        sql`
          SELECT run, EXISTS (
            SELECT 1 FROM thread_turn_part p JOIN thread_turn t ON t.id = p.turn_id
            WHERE t.thread_id = ${threadId}
          ) AS agentStarted
          FROM worktree_setup WHERE thread_id = ${threadId}
        `.pipe(
          Effect.flatMap(decodeSetups),
          Effect.map(([found]) => found ?? null),
        )

      const snapshot = Effect.fnUntraced(function* (
        threadId: string,
        latest?: number,
        before?: string,
      ) {
        const turns = yield* latest === undefined
          ? wholeRowsBefore(threadId, before)
          : turnsBefore(threadId, latest, before)

        return TranscriptSnapshot.make({
          ...(yield* pageOf(threadId, turns)),
          waiting: ((yield* SubscriptionRef.get(waiting)).get(threadId) ?? []).map(
            ({ part }) => part,
          ),
          queued: yield* queued(threadId),
          status: statuses.get(threadId) ?? null,
          setup: runningSetups.get(threadId) ?? (yield* savedSetup(threadId))?.run ?? null,
          agentStatuses: agentStatuses.get(threadId)?.agentStatuses ?? [],
          backgroundTasks: agentStatuses.get(threadId)?.backgroundTasks ?? [],
        })
      })

      const doneCalls = (threadId: string, names: ReadonlyArray<string>) =>
        sql`
          SELECT p.turn_id AS turnId, p.part AS part
          FROM thread_turn_part p JOIN thread_turn t ON t.id = p.turn_id
          WHERE ${sql.and([
            sql`t.thread_id = ${threadId}`,
            "json_extract(p.part, '$._tag') = 'ToolCall'",
            sql`json_extract(p.part, '$.name') IN ${sql.in(names)}`,
            "json_extract(p.part, '$.status') = 'done'",
          ])}
          ORDER BY t.rowid, p.position
        `.pipe(
          Effect.flatMap(decodeParts),
          Effect.map((rows) =>
            rows.flatMap(({ turnId, part }): ReadonlyArray<DoneCall> =>
              Predicate.isTagged(part, "ToolCall") ? [{ turnId, call: part }] : [],
            ),
          ),
          stored("read a Thread's tool calls"),
        )

      const advanceThreads = Effect.fn("Transcripts.advanceThreads")(function* (
        threadIds: ReadonlyArray<string>,
        event: TurnEvent,
      ) {
        yield* Effect.forEach(
          threadIds,
          (threadId) =>
            Effect.gen(function* () {
              const turnId = yield* runningTurn(threadId).pipe(stored("read a running Turn"))

              if (turnId !== null) yield* advance(threadId, turnId, event)

              if (event.type === "notOnHost")
                yield* setAgentStatuses(threadId, AgentStatusesChanged.make({ agentStatuses: [] }))
            }),
          { concurrency: 1, discard: true },
        )
      })

      const setStatus = (threadId: string, status: string | null) =>
        withThread(
          threadId,
          Effect.suspend(() => {
            if (status === null) statuses.delete(threadId)
            else statuses.set(threadId, status)

            return PubSub.publish(published, {
              threadId,
              update: StatusChanged.make({ status }),
            })
          }),
        )

      const publishSetup = (threadId: string, setup: SetupRun | null) =>
        PubSub.publish(published, { threadId, update: SetupChanged.make({ setup }) })

      const watch = (threadId: string) =>
        Stream.unwrap(
          withThread(
            threadId,
            Effect.gen(function* () {
              const live = yield* PubSub.subscribe(published)
              const first = yield* snapshot(threadId)

              return Stream.succeed<TranscriptUpdate>(first).pipe(
                Stream.concat(
                  Stream.fromSubscription(live).pipe(
                    Stream.filter((entry) => entry.threadId === threadId),
                    Stream.map(({ update }) => update),
                  ),
                ),
              )
            }),
          ).pipe(stored("read a transcript")),
        )

      return Transcripts.of({
        save,
        advance: Effect.fn("Transcripts.advance")(advance),
        advanceThreads,
        watch,
        turnOver: (threadId, turnId) =>
          watch(threadId).pipe(
            Stream.filter(
              (update) =>
                Predicate.isTagged(update, "Snapshot") || Predicate.isTagged(update, "TurnEnded"),
            ),
            Stream.mapEffect(() => stored("read a running Turn")(runningTurn(threadId))),
            Stream.filter((running) => running !== turnId),
            Stream.runHead,
            Effect.asVoid,
          ),
        watchDoneCalls: (threadId, names) =>
          Stream.unwrap(
            Effect.map(PubSub.subscribe(published), (live) =>
              Stream.fromSubscription(live).pipe(
                Stream.filter(
                  ({ threadId: changed, update }) =>
                    changed === threadId && mayChangeDoneCalls(update, names),
                ),
                Stream.buffer({ capacity: 1, strategy: "sliding" }),
                Stream.mapEffect(() => doneCalls(threadId, names)),
                (changed) => Stream.concat(Stream.fromEffect(doneCalls(threadId, names)), changed),
              ),
            ),
          ),
        read: (threadId, turns, before) =>
          stored("read a transcript")(withThread(threadId, snapshot(threadId, turns, before))),
        unseenTurns: (threadId, turnId, session) =>
          stored("read the Turns an agent hasn't seen")(
            withThread(threadId, unseenTurns(threadId, turnId, session)),
          ),
        lastSession: (threadId) =>
          stored("read what ran a Thread's last Turn")(
            lastRanOn(threadId, sql`t.ended IS NOT NULL AND ${replied}`).pipe(
              Effect.map((last) => last?.ranOn ?? null),
            ),
          ),
        startedTurn: (threadId, turnId) =>
          Stream.unwrap(
            Effect.map(PubSub.subscribe(published), (live) =>
              Stream.fromSubscription(live).pipe(
                Stream.filter(
                  ({ threadId: changed, update }) =>
                    changed === threadId &&
                    Predicate.isTagged(update, "TurnStarted") &&
                    update.turnId === turnId,
                ),
                Stream.mapEffect(() => turnWithId(threadId, turnId)),
                (later) => Stream.concat(Stream.fromEffect(turnWithId(threadId, turnId)), later),
              ),
            ),
          ).pipe(Stream.flattenIterable, Stream.runHead, Effect.map(Option.getOrThrow)),
        loadEarlier: (threadId, before) =>
          stored("read earlier Turns")(
            withThread(
              threadId,
              wholeRowsBefore(threadId, before).pipe(
                Effect.flatMap((turns) => pageOf(threadId, turns)),
                Effect.flatMap((page) =>
                  PubSub.publish(published, {
                    threadId,
                    update: EarlierTurns.make({ before, ...page }),
                  }),
                ),
              ),
            ),
          ),
        runningTurn: (threadId) => stored("read a running Turn")(runningTurn(threadId)),
        idle: (threadId) =>
          stored("read whether a Thread is idle")(
            thread(threadId).pipe(
              Effect.map((state) => state.running === null && state.queued.length === 0),
            ),
          ),
        owedWork: (threadId) => stored("read what to tell a Thread again")(owedWorkOf(threadId)),
        owedSubscribers: stored("read whom to tell something again")(
          Effect.zipWith(leadsToWake, undeliveredTo, (leads, others) => [...leads, ...others]),
        ),
        runningMessage: (threadId) =>
          stored("read a running Turn")(
            sql`SELECT message FROM thread_turn WHERE thread_id = ${threadId} AND ended IS NULL`.pipe(
              Effect.flatMap(decodeMessages),
              Effect.map(([turn]) => (turn === undefined ? null : plainMessage(turn.message))),
            ),
          ),
        carriesOutMessage: (threadId, turnId) =>
          turnId === null
            ? Effect.succeed(false)
            : stored("read what a Turn carries out")(
                sql`
                  SELECT t.context FROM thread_turn t
                  WHERE t.thread_id = ${threadId} AND t.unprompted = 0
                    AND ${neverReachedAgent} IS NOT TRUE
                    AND EXISTS (
                      SELECT 1 FROM thread_turn
                      WHERE id = ${turnId} AND thread_id = ${threadId} AND ended IS NULL
                    )
                  ORDER BY t.rowid DESC LIMIT 1
                `.pipe(
                  Effect.flatMap(decodeContexts),
                  Effect.map(
                    ([turn]) =>
                      turn !== undefined &&
                      (turn.context === null ||
                        isMessageContext(turn.context) ||
                        givenBack(turn.context).length > 0),
                  ),
                ),
              ),
        lastMessageTurn: (threadId) =>
          stored("read the last Turn a message reached")(
            sql`
              SELECT t.id FROM thread_turn t
              WHERE t.thread_id = ${threadId} AND ${messageReached}
              ORDER BY t.rowid DESC LIMIT 1
            `.pipe(
              Effect.flatMap(decodeTurnIds),
              Effect.map(([turn]) => turn?.id ?? null),
            ),
          ),
        promptedBetween: (threadId, after, until) => {
          const inRange = sentBetween(threadId, after, until)

          return stored("read what prompted a Thread's Turns")(
            sql`
              SELECT t.context AS context, t.unprompted AS unprompted
              FROM thread_turn t
              WHERE ${inRange} AND (t.unprompted = 1 OR ${messageStarted})
              UNION ALL
              SELECT json_extract(p.part, '$.context') AS context, 0 AS unprompted
              FROM thread_turn t JOIN thread_turn_part p ON p.turn_id = t.id
              WHERE ${inRange} AND json_extract(p.part, '$._tag') = 'Steer'
            `.pipe(
              Effect.flatMap(decodePrompts),
              Effect.map((prompts) => {
                if (prompts.length === 0) return null

                const sent = prompts.filter(({ unprompted }) => !unprompted)

                if (sent.length === 0) return "backgroundWork"

                return sent.some(({ context }) => isFromAgent(context)) ? "agent" : "user"
              }),
            ),
          )
        },
        userWroteBetween: (threadId, after, until) => {
          const inRange = sentBetween(threadId, after, until)

          return stored("read what the user wrote to a Thread")(
            sql`
              SELECT t.message AS message, t.feedback AS feedback, t.rowid AS turn, -1 AS position
              FROM thread_turn t
              WHERE ${inRange} AND t.unprompted = 0 AND ${writtenByUser(sql`t.context`)}
              UNION ALL
              SELECT json_extract(p.part, '$.message') AS message, '[]' AS feedback,
                t.rowid AS turn, p.position AS position
              FROM thread_turn t JOIN thread_turn_part p ON p.turn_id = t.id
              WHERE ${inRange} AND json_extract(p.part, '$._tag') = 'Steer'
                AND ${writtenByUser(sql`json_extract(p.part, '$.context')`)}
              ORDER BY turn, position
            `.pipe(
              Effect.flatMap(decodeUserMessages),
              Effect.map((messages) =>
                messages
                  .flatMap(({ message, feedback }) => [
                    plainMessage(message),
                    feedbackText(feedback),
                  ])
                  .filter((text) => text.trim() !== ""),
              ),
            ),
          )
        },
        lastMessageOf: (threadId, endedAt) =>
          stored("read a Turn's last message")(
            sql`
              SELECT json_extract(p.part, '$.text') AS message
              FROM thread_turn t JOIN thread_turn_part p ON p.turn_id = t.id
              WHERE t.thread_id = ${threadId}
                AND json_extract(t.ended, '$.at') = ${DateTime.formatIso(endedAt)}
                AND ${writtenText}
              ORDER BY t.rowid DESC, p.position DESC LIMIT 1
            `.pipe(
              Effect.flatMap(decodeMessages),
              Effect.map(([last]) => last?.message ?? null),
            ),
          ),
        unfinishedTurns: stored("read the unfinished Turns")(
          sql`SELECT thread_id AS threadId, id AS turnId FROM thread_turn WHERE ended IS NULL`.pipe(
            Effect.flatMap(decodeUnfinished),
          ),
        ),
        runningUpdates: stored("read the running Updates")(
          sql`SELECT thread_id AS threadId, context FROM thread_turn WHERE ended IS NULL`.pipe(
            Effect.flatMap(decodeRunningContexts),
            Effect.map((running) =>
              running.flatMap(({ threadId, context }) =>
                Predicate.isTagged(context, "Update") ? [{ threadId, update: context }] : [],
              ),
            ),
          ),
        ),
        lastEndedUpdate: (threadId) =>
          stored("read the last Update that ended")(
            sql`
              SELECT context, ended FROM thread_turn
              WHERE thread_id = ${threadId} AND ended IS NOT NULL
              ORDER BY rowid DESC LIMIT 1
            `.pipe(
              Effect.flatMap(decodeEndedContexts),
              Effect.map(([last]) =>
                last !== undefined && Predicate.isTagged(last.context, "Update")
                  ? { update: last.context, ended: last.ended }
                  : null,
              ),
            ),
          ),
        createThread: (threadId, first, insert, publish) =>
          changeWith(
            threadId,
            Effect.gen(function* () {
              const saved = yield* insert

              if (first === null) return [saved, []] as const

              const { updates } = yield* step(threadId, {
                type: "startIfIdle",
                message: { ...first, id: randomUUID() },
                aheadOfQueued: false,
              })

              return [saved, updates] as const
            }),
            publish,
          ).pipe(stored("create a Thread")),
        startIfIdle: (threadId, turn, record, aheadOfQueued = false) =>
          stored("start a Turn")(
            changeWith(
              threadId,
              Effect.gen(function* () {
                const message = { ...turn, id: randomUUID() }

                const { outcome, updates } = yield* step(threadId, {
                  type: "startIfIdle",
                  message,
                  aheadOfQueued,
                })

                if (outcome.type === "started") yield* record(message.id)

                return [undefined, updates] as const
              }),
            ),
          ),
        startOrQueue: (threadId, sent, feedback = Effect.succeed([]), messageId) =>
          stored("send a message")(
            changeWith(
              threadId,
              Effect.gen(function* () {
                if (messageId !== undefined) {
                  yield* writing(
                    sql`INSERT INTO thread_receipt (thread_id,message_id) VALUES (${threadId},${messageId})`,
                  )

                  const [unsent] = yield* sql<{
                    readonly message: string
                  }>`SELECT message FROM thread_unsent_message WHERE thread_id = ${threadId}`

                  if (unsent?.message.trim() === sent.message)
                    yield* writing(
                      sql`DELETE FROM thread_unsent_message WHERE thread_id = ${threadId} AND images = ${encodeImages(sent.images)}`,
                    )
                }

                const message = {
                  ...sent,
                  feedback: yield* feedback,
                  id: messageId ?? randomUUID(),
                }

                const { outcome, updates } = yield* step(threadId, { type: "send", message })

                return [outcome.type === "started" ? "started" : "queued", updates] as const
              }),
            ),
          ),
        answerAsync: (threadId, requestId, given) =>
          stored("answer a Question")(
            changeWith(
              threadId,
              Effect.gen(function* () {
                const open = yield* openQuestion(threadId, requestId)
                const answered = answerRequest(open.part, given)

                if (!Predicate.isTagged(answered, "Question") || answered.answers === null)
                  return yield* new ThreadError({
                    message: "That answer doesn't fit the Question.",
                  })

                const closed = yield* closeQuestion(open, answered)

                const message: QueuedMessage = {
                  id: randomUUID(),
                  message: answerMessage(answered.questions, answered.answers),
                  images: [],
                  feedback: [],
                  context: QuestionAnswered.make({
                    requestId,
                    ...(answered.answeredBy !== undefined && { lead: answered.answeredBy }),
                  }),
                }

                const { outcome, updates } = yield* step(threadId, { type: "send", message })

                return [outcome.type === "queued" ? message : null, [closed, ...updates]] as const
              }),
            ),
          ),
        dismissQuestion: (threadId, requestId) =>
          stored("dismiss a Question")(
            change(
              threadId,
              Effect.gen(function* () {
                const open = yield* openQuestion(threadId, requestId)

                return [yield* closeQuestion(open, { ...open.part, status: "dismissed" })]
              }),
            ),
          ),
        dismissQuestions: (threadId) =>
          stored("dismiss Questions")(
            change(
              threadId,
              openQuestions(threadId).pipe(
                Effect.flatMap(
                  Effect.forEach(
                    (open) => closeQuestion(open, { ...open.part, status: "dismissed" }),
                    { concurrency: 1 },
                  ),
                ),
              ),
            ),
          ),
        cancelQueued: (threadId, queuedId, restore = () => Effect.void) =>
          stored("cancel a Queued message")(
            change(
              threadId,
              Effect.gen(function* () {
                const { outcome, updates } = yield* step(threadId, {
                  type: "cancelQueued",
                  queuedId,
                })

                if (outcome.type === "canceled") {
                  yield* restore(outcome.feedback)

                  return updates
                }

                const [started] = yield* sql`
                  SELECT id FROM thread_turn WHERE id = ${queuedId} AND thread_id = ${threadId}
                `.pipe(Effect.flatMap(decodeTurnIds))

                return started === undefined ? [] : yield* new QueuedMessageStarted()
              }),
            ),
          ),
        cancelQueuedFrom: (threadId, sender) =>
          stored("cancel Queued messages")(
            changeWith(
              threadId,
              Effect.map(
                step(threadId, { type: "cancelQueuedFrom", threadId: sender }),
                ({ outcome, updates }) =>
                  [
                    outcome.type === "canceledFrom"
                      ? { canceled: outcome.canceled, stillQueued: outcome.stillQueued }
                      : { canceled: 0, stillQueued: 0 },
                    updates,
                  ] as const,
              ),
            ),
          ),
        sendQueued: (threadId, queuedId) =>
          stored("send a Queued message")(
            changeWith(
              threadId,
              Effect.flatMap(
                step(threadId, { type: "sendQueued", queuedId }),
                ({ outcome, updates }) =>
                  outcome.type === "busy"
                    ? Effect.fail(new ThreadBusy())
                    : Effect.succeed([
                        outcome.type === "steering" ? outcome.message : null,
                        updates,
                      ] as const),
              ),
            ),
          ),
        returnSteer: (threadId, steer, { mayHaveArrived, stoppedTurn }) =>
          stored("queue a Steer again")(
            change(
              threadId,
              Effect.gen(function* () {
                const [last] = yield* states(
                  threadId,
                  sql`rowid = (SELECT MAX(rowid) FROM thread_turn WHERE thread_id = ${threadId})`,
                )

                const { updates } = yield* step(threadId, {
                  type: "steerReturned",
                  message: queuedAgain(steer),
                  mayHaveArrived,
                  lastEnding: last?.ended?.ending ?? null,
                  whileStopping: last?.id === stoppedTurn,
                })

                return updates
              }),
            ),
          ),
        subscribeStarted: PubSub.subscribe(published).pipe(
          Effect.map((live) =>
            Stream.fromSubscription(live).pipe(
              Stream.flatMap(({ threadId, update, reported }) =>
                Predicate.isTagged(update, "TurnStarted") && !reported
                  ? Stream.succeed({ ...update, threadId })
                  : Stream.empty,
              ),
            ),
          ),
        ),
        subscribeEnded: PubSub.subscribe(published).pipe(
          Effect.map((live) =>
            Stream.fromSubscription(live).pipe(
              Stream.filter(({ update }) => Predicate.isTagged(update, "TurnEnded")),
              Stream.map(({ threadId }) => threadId),
            ),
          ),
        ),
        subscribeMaybeIdle: PubSub.subscribe(published).pipe(
          Effect.map((live) =>
            Stream.fromSubscription(live).pipe(
              Stream.filter(
                ({ update }) =>
                  Predicate.isTagged(update, "TurnEnded") ||
                  Predicate.isTagged(update, "QueuedMessagesChanged"),
              ),
              Stream.map(({ threadId }) => threadId),
            ),
          ),
        ),
        lastEnds: (threadIds) =>
          stored("read how Turns ended")(
            threadIds.length === 0
              ? Effect.succeed(new Map())
              : lastEnds([sql.in("a.id", threadIds)]).pipe(
                  Effect.map(
                    (rows) => new Map(rows.map(({ threadId, ended }) => [threadId, ended])),
                  ),
                ),
          ),
        waiting: SubscriptionRef.changes(waiting),
        waitingNow: SubscriptionRef.get(waiting),
        isWaiting: (threadId) =>
          SubscriptionRef.get(waiting).pipe(Effect.map((current) => current.has(threadId))),
        waitingRequest: (threadId, requestId) =>
          SubscriptionRef.get(waiting).pipe(
            Effect.map(
              (current) =>
                current.get(threadId)?.find(({ part }) => part.requestId === requestId)?.part,
            ),
          ),
        unseen: SubscriptionRef.changes(unseen),
        ended: SubscriptionRef.changes(lastEnded),
        running: SubscriptionRef.changes(runningThreads),
        runningNow: SubscriptionRef.get(runningThreads),
        backgroundActivity: SubscriptionRef.changes(activityByThread),
        backgroundActivityNow: SubscriptionRef.get(activityByThread),
        backgroundTasks: (threadId) =>
          Effect.sync(() => agentStatuses.get(threadId)?.backgroundTasks ?? []),
        markSeen: (threadId, endedAt) => {
          const at = DateTime.formatIso(endedAt)

          return stored("mark a Turn seen")(
            changeSeen(
              threadId,
              Effect.all(
                [
                  sql`
                    UPDATE thread SET turn_seen_at = ${at}
                    WHERE id = ${threadId} AND (turn_seen_at IS NULL OR turn_seen_at < ${at})
                  `,
                  sql`
                    UPDATE global_chat_session SET turn_seen_at = ${at}
                    WHERE id = ${threadId} AND (turn_seen_at IS NULL OR turn_seen_at < ${at})
                  `,
                ],
                { concurrency: 1, discard: true },
              ),
            ),
          )
        },
        markUnseen: (threadId) =>
          stored("mark a Turn unseen")(
            changeSeen(threadId, sql`UPDATE thread SET turn_seen_at = NULL WHERE id = ${threadId}`),
          ),
        setStatus,
        setup: (threadId) => stored("read a worktree's setup")(savedSetup(threadId)),
        showSetup: (threadId, running) =>
          threadLock.step(threadId, {
            check: Effect.void,
            save: () => Effect.void,
            apply: () =>
              Effect.suspend(() => {
                runningSetups.set(threadId, running)

                return publishSetup(threadId, running).pipe(Effect.asVoid)
              }),
          }),
        dropSetup: (threadId) =>
          threadLock.step(threadId, {
            check: Effect.void,
            save: () => Effect.void,
            apply: () =>
              Effect.suspend(() =>
                runningSetups.delete(threadId)
                  ? publishSetup(threadId, null).pipe(Effect.asVoid)
                  : Effect.void,
              ),
          }),
        saveSetup: (threadId, finished) =>
          threadLock
            .step(threadId, {
              check: Effect.void,
              save: () =>
                writing(
                  sql`UPDATE worktree_setup SET run = ${encodeSetup(finished)} WHERE thread_id = ${threadId}`,
                ),
              apply: () =>
                Effect.suspend(() => {
                  runningSetups.delete(threadId)

                  return publishSetup(threadId, finished).pipe(Effect.asVoid)
                }),
            })
            .pipe(stored("save a worktree's setup")),
        remove: Effect.fn("Transcripts.remove")(function* (threadId, deletes) {
          yield* threadLock.step(threadId, {
            check: Effect.void,
            save: () =>
              Effect.gen(function* () {
                yield* sql`
                  DELETE FROM thread_turn_part
                  WHERE turn_id IN (SELECT id FROM thread_turn WHERE thread_id = ${threadId})
                `
                yield* sql`DELETE FROM thread_turn WHERE thread_id = ${threadId}`
                yield* sql`DELETE FROM thread_receipt WHERE thread_id = ${threadId}`
                yield* sql`DELETE FROM thread_queued_message WHERE thread_id = ${threadId}`
                yield* sql`DELETE FROM visualization WHERE thread_id = ${threadId}`
                yield* sql`DELETE FROM worktree_setup WHERE thread_id = ${threadId}`
                yield* Effect.all(deletes, { concurrency: 1, discard: true })
              }).pipe(sql.withTransaction),
            apply: () =>
              Effect.gen(function* () {
                statuses.delete(threadId)
                agentStatuses.delete(threadId)
                yield* markWaiting(threadId, [])
                yield* setUnseen(threadId, undefined)
                yield* setLastEnded(threadId, undefined)
                yield* setRunning(threadId, false)
                yield* setBackgroundActivity(threadId, null)
              }),
          })
        }, stored("remove a transcript")),
      })
    }),
  )
}
