import {
  type Turn,
  ThreadBusy,
  ThreadError,
  type FeedbackNote,
  isNothingUnsent,
  mentionedToDoIds,
  type MessageDelivery,
  type MessageWithContext,
  nothingUnsent,
  type HostAnswer,
  type RequestNotWaiting,
  RequestWaiting,
  type SentMessage,
  ToDo,
  type TurnContext,
  withContextOf,
} from "@glass/contracts"
import { Context, Effect, Layer, Option, Predicate, Schema, Scope, Stream } from "effect"
import { SqlClient } from "effect/sql"
import type { DeliveredTurn } from "./agentHost/deliveredMessage"
import type { TurnSettings } from "./agentHost/protocol"
import { boundHostCall } from "./hostControl"
import { WriteLock } from "./writeLock"
import { type HostCallError, type HostClient, hostFailure, replyLost } from "./Placement"
import { type LeadMandate, prompt } from "./prompt"
import { ToDos } from "./ToDos"
import {
  encodeImages,
  type IdleTurn,
  type StartedTurn,
  StoredMessage,
  Transcripts,
} from "./Transcripts"
import type { TurnEvent } from "./turnState"
import { annotateUnit } from "./wideEvents"

const threadLock = WriteLock.keyed("ThreadTurns.thread")

const newThreadUnsentLock = WriteLock.keyed("ThreadTurns.newThreadUnsent")

type HostCall<Name extends keyof HostClient> = (
  input: Parameters<HostClient[Name]>[0],
) => ReturnType<HostClient[Name]>

export interface ThreadHost {
  readonly StartThread: HostCall<"StartThread">
  readonly StartGlobalChat: HostCall<"StartGlobalChat">
  readonly StartTurn: HostCall<"StartTurn">
  readonly AnswerRequest: HostCall<"AnswerRequest">
  readonly Steer: HostCall<"Steer">
  readonly StopTurn: HostCall<"StopTurn">
  readonly StopBackgroundTask: HostCall<"StopBackgroundTask">
}

export interface ClaimedThread {
  readonly id: string
  readonly ensureStarted: (client: ThreadHost) => Effect.Effect<void, HostCallError>
  readonly settings: TurnSettings
  readonly mandate: Effect.Effect<LeadMandate | null, ThreadError>
  readonly prepareHost: Effect.Effect<ThreadHost, ThreadError>
  readonly connectedHost: Effect.Effect<Option.Option<ThreadHost>>
}

type ClaimThread = (threadId: string) => Effect.Effect<Option.Option<ClaimedThread>, ThreadError>

export interface Served {
  readonly claim: ClaimThread
  readonly lost: Stream.Stream<ReadonlyArray<string>>
  readonly restarted: Effect.Effect<{
    readonly kept: ReadonlyArray<string>
    readonly gone: ReadonlyArray<string>
  }>
}

export type Delivery = "dispatched" | "superseded" | "failed" | "pending"

export type StartIdle = (
  turn: IdleTurn,
  record: (turnId: string) => Effect.Effect<void, ThreadError>,
) => Effect.Effect<void, ThreadError>

type StartedMessage = Pick<Turn, "message" | "images" | "context" | "feedback">

interface Prepared {
  readonly client: ThreadHost
  readonly message: DeliveredTurn
}

const decodeUnsent = Schema.decodeUnknownEffect(Schema.Array(StoredMessage))

const unsentFailure = () =>
  new ThreadError({ message: "Couldn't read or save your unsent message. Try again." })

const refused = (error: HostCallError): TurnEvent => ({
  type: "refused",
  reason: hostFailure(error),
})

const steerReplyLost = () =>
  new ThreadError({
    message:
      "Glass lost touch with the agent while steering, so it may already have your message. If it isn't in the Turn or Queued once the Turn ends, send it again.",
  })

const stopOn = (client: ThreadHost, threadId: string, turnId: string) =>
  boundHostCall(client.StopTurn({ threadId, turnId })).pipe(
    Effect.tapError((cause) => Effect.logWarning("Couldn't stop a Turn", cause)),
    Effect.orElseSucceed(() => false),
  )

const stopHost = (thread: ClaimedThread, turnId: string) =>
  thread.connectedHost.pipe(
    Effect.flatMap((running) =>
      Option.isNone(running) ? Effect.succeed(false) : stopOn(running.value, thread.id, turnId),
    ),
  )

export class ThreadTurns extends Context.Service<
  ThreadTurns,
  {
    readonly serve: (threads: Served) => Effect.Effect<void>
    readonly whileIdle: <A, E>(
      threadId: string,
      effect: Effect.Effect<A, E>,
    ) => Effect.Effect<A, E | ThreadBusy | ThreadError>
    readonly send: (
      threadId: string,
      message: MessageWithContext,
      feedback?: Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadError>,
    ) => Effect.Effect<MessageDelivery, RequestWaiting | ThreadError>
    readonly steer: (
      thread: ClaimedThread,
      message: MessageWithContext,
    ) => Effect.Effect<void, RequestWaiting | ThreadError>
    readonly whenIdle: <E>(
      threadId: string,
      effect: (start: StartIdle, threadId: string) => Effect.Effect<void, E>,
    ) => Effect.Effect<void, E | ThreadError>
    readonly sendQueued: (
      threadId: string,
      queuedId: string,
    ) => Effect.Effect<void, ThreadBusy | ThreadError>
    readonly stop: (thread: ClaimedThread) => Effect.Effect<void, ThreadError>
    readonly stopBackgroundTask: (
      thread: ClaimedThread,
      taskId: string,
    ) => Effect.Effect<void, ThreadError>
    readonly answer: (
      thread: ClaimedThread,
      requestId: string,
      answer: HostAnswer,
    ) => Effect.Effect<void, RequestNotWaiting | ThreadError>
    readonly unsent: (threadId: string) => Effect.Effect<SentMessage, ThreadError>
    readonly saveUnsent: (threadId: string, unsent: SentMessage) => Effect.Effect<void, ThreadError>
    readonly removeUnsent: (threadId: string) => Effect.Effect<void, ThreadError>
    readonly newThreadUnsent: Effect.Effect<SentMessage, ThreadError>
    readonly saveNewThreadUnsent: (unsent: SentMessage) => Effect.Effect<void, ThreadError>
  }
>()("@glass/server/ThreadTurns") {
  static readonly layer = Layer.effect(
    ThreadTurns,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const transcripts = yield* Transcripts
      const toDos = yield* ToDos
      const scope = yield* Scope.Scope
      const withThread = threadLock.exclusive
      const handOvers = new Map<string, object>()

      const delivered = Effect.fnUntraced(function* <Context extends TurnContext>(
        sent: SentMessage & { readonly context: Context | null },
        feedback: ReadonlyArray<FeedbackNote>,
        mandate: LeadMandate | null,
      ) {
        if (Predicate.isTagged(sent.context, "AgentReview"))
          return { ...withContextOf(sent), mentionedImages: [], prompt: sent.message }

        const ids = mentionedToDoIds(sent.message)

        const listed =
          ids.length === 0
            ? []
            : yield* toDos.list().pipe(
                Effect.tapError((cause) =>
                  Effect.logWarning("Couldn't read mentioned To-dos", cause),
                ),
                Effect.orElseSucceed(() => []),
              )

        const found = ids.flatMap((id) => listed.find((toDo) => toDo.id === id) ?? [])

        const mentioned = yield* Effect.forEach(
          found,
          (toDo) =>
            Effect.forEach(toDo.images, ({ id }) => toDos.readImage(id, "full"), {
              concurrency: "unbounded",
            }).pipe(
              Effect.map((images) => ({ toDo, images })),
              Effect.tapError((cause) =>
                Effect.logWarning("Couldn't read a mentioned To-do's images", cause),
              ),
              Effect.orElseSucceed(() => {
                const { id, title, notes, done } = toDo

                return { toDo: new ToDo({ id, title, notes, done, images: [] }), images: [] }
              }),
            ),
          { concurrency: "unbounded" },
        )

        return {
          ...withContextOf(sent),
          mentionedImages: mentioned.flatMap(({ images }) => images),
          prompt: prompt(
            sent.message,
            mentioned.map(({ toDo }) => toDo),
            { context: sent.context, feedback, mandate },
          ),
        }
      })

      const prepare = (thread: ClaimedThread, sent: StartedMessage) =>
        Effect.gen(function* () {
          const client = yield* thread.prepareHost

          const [, message] = yield* Effect.all(
            [
              thread.ensureStarted(client),
              thread.mandate.pipe(
                Effect.flatMap((mandate) => delivered(sent, sent.feedback, mandate)),
              ),
            ],
            { concurrency: "unbounded" },
          )

          return { client, message } satisfies Prepared
        })

      const failTurn = (threadId: string, turnId: string, reason: string) =>
        transcripts.advance(threadId, turnId, { type: "refused", reason }).pipe(
          Effect.catch((cause) => Effect.logWarning("Couldn't fail an undelivered Turn", cause)),
          Effect.as("failed" as const satisfies Delivery),
        )

      const settleUndelivered = (
        thread: ClaimedThread,
        turnId: string,
        error: HostCallError,
        event: TurnEvent,
        handedOver: boolean,
      ) =>
        Effect.gen(function* () {
          const change = yield* transcripts.advance(thread.id, turnId, event)

          if (
            change === null ||
            change.before.phase === "ended" ||
            (handedOver && change.before.phase === "sent")
          )
            return "superseded" as const satisfies Delivery

          if (change.after.phase === "ended") return "failed" as const satisfies Delivery

          yield* transcripts.setStatus(thread.id, hostFailure(error))

          return "pending" as const satisfies Delivery
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Couldn't settle an undelivered Turn", cause).pipe(
              Effect.as("failed" as const satisfies Delivery),
            ),
          ),
        )

      const dispatch = (thread: ClaimedThread, turnId: string, { client, message }: Prepared) =>
        Effect.gen(function* () {
          const threadId = thread.id

          const handOver = {}

          const handed = yield* withThread(
            threadId,
            transcripts.advance(threadId, turnId, { type: "handOver" }).pipe(
              Effect.tap((change) =>
                Effect.sync(() => {
                  if (change?.before.phase === "sent") handOvers.set(turnId, handOver)
                }),
              ),
            ),
          )

          if (handed?.before.phase !== "sent") return "superseded" as const satisfies Delivery

          const started = yield* boundHostCall(
            client.StartTurn({ threadId, turnId, ...message, ...thread.settings }),
          ).pipe(
            Effect.as("accepted" as const),
            Effect.catch((error) => Effect.succeed(error)),
          )

          return yield* withThread(
            threadId,
            Effect.gen(function* () {
              const current = handOvers.get(turnId) === handOver

              if (current) handOvers.delete(turnId)

              if (current && started !== "accepted")
                return yield* settleUndelivered(
                  thread,
                  turnId,
                  started,
                  replyLost(started) ? { type: "deliveryLost" } : refused(started),
                  true,
                ).pipe(Effect.tap(() => stopOn(client, threadId, turnId)))

              if (current && (yield* transcripts.runningTurn(threadId)) === turnId)
                return "dispatched" as const satisfies Delivery

              if (started === "accepted") yield* stopOn(client, threadId, turnId)

              return "superseded" as const satisfies Delivery
            }),
          )
        })

      const deliver = (thread: ClaimedThread, turnId: string, sent: StartedMessage) =>
        prepare(thread, sent).pipe(
          Effect.flatMap((prepared) => dispatch(thread, turnId, prepared)),
          Effect.catch((error) =>
            Effect.yieldNow.pipe(
              Effect.andThen(settleUndelivered(thread, turnId, error, refused(error), false)),
            ),
          ),
          Effect.tap((delivery) =>
            annotateUnit({ thread_id: thread.id, turn_id: turnId, delivery }),
          ),
          Effect.withSpan("ThreadTurns.deliver", { root: true }),
        )

      const serve = Effect.fnUntraced(function* ({ claim, lost, restarted }: Served) {
        const deliverStarted = ({
          threadId,
          turnId,
          message,
          images,
          context,
          feedback,
        }: StartedTurn) =>
          claim(threadId).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.void,
                onSome: (thread) =>
                  deliver(thread, turnId, { message, images, context, feedback }).pipe(
                    Effect.forkIn(scope),
                    Effect.asVoid,
                  ),
              }),
            ),
            Effect.catch((error) => failTurn(threadId, turnId, error.message)),
          )

        const started = yield* transcripts.subscribeStarted.pipe(Scope.provide(scope))

        yield* lost.pipe(
          Stream.runForEach((threadIds) =>
            transcripts
              .advanceThreads(threadIds, { type: "notOnHost" })
              .pipe(Effect.catch((cause) => Effect.logWarning("Couldn't cut off Turns", cause))),
          ),
          Effect.forkIn(scope),
        )

        const before = yield* transcripts.unfinishedTurns.pipe(Effect.orDie)

        const { kept, gone } = yield* restarted

        const restart = (threadIds: ReadonlyArray<string>, event: TurnEvent) =>
          Effect.forEach(
            before.filter(({ threadId }) => threadIds.includes(threadId)),
            ({ threadId, turnId }) => transcripts.advance(threadId, turnId, event),
            { discard: true },
          )

        yield* restart([...kept, ...gone], { type: "glassRestarted" }).pipe(
          Effect.andThen(restart(gone, { type: "notOnHost" })),
          Effect.orDie,
        )

        yield* started.pipe(Stream.runForEach(deliverStarted), Effect.forkIn(scope))
      })

      const refuseWhileWaiting = (threadId: string) =>
        transcripts
          .isWaiting(threadId)
          .pipe(Effect.flatMap((waiting) => (waiting ? new RequestWaiting() : Effect.void)))

      const trySteer = (thread: ClaimedThread, sent: MessageWithContext) =>
        Effect.gen(function* () {
          const threadId = thread.id

          if ((yield* transcripts.runningTurn(threadId)) === null) return false

          const running = yield* thread.connectedHost

          if (Option.isNone(running)) return false

          const message = yield* delivered(sent, [], null)

          return yield* boundHostCall(running.value.Steer({ threadId, ...message })).pipe(
            Effect.as(true),
            Effect.tapError((cause) => Effect.logWarning("Couldn't Steer a Turn", cause)),
            Effect.catch((error) =>
              replyLost(error) || Predicate.isTagged(error, "ThreadError")
                ? Effect.fail(steerReplyLost())
                : Effect.succeed(false),
            ),
          )
        })

      const stop = Effect.fn("ThreadTurns.stop")(function* (thread: ClaimedThread) {
        const threadId = thread.id

        yield* withThread(
          threadId,
          Effect.gen(function* () {
            const runningId = yield* transcripts.runningTurn(threadId)

            if (runningId === null) return

            const change = yield* transcripts.advance(threadId, runningId, { type: "stop" })

            if (change?.after.phase !== "stopping") return

            if (!(yield* stopHost(thread, runningId)))
              yield* transcripts.advance(threadId, runningId, { type: "notOnHost" })
          }),
        )
      })

      const stopBackgroundTask = Effect.fn("ThreadTurns.stopBackgroundTask")(function* (
        thread: ClaimedThread,
        taskId: string,
      ) {
        const running = yield* thread.connectedHost

        if (Option.isNone(running))
          return yield* new ThreadError({
            message: "Glass can't reach this Thread's agent to stop that task. Try again.",
          })

        return yield* boundHostCall(
          running.value.StopBackgroundTask({ threadId: thread.id, taskId }),
        ).pipe(Effect.mapError((error) => new ThreadError({ message: hostFailure(error) })))
      })

      const answer = Effect.fn("ThreadTurns.answer")(function* (
        thread: ClaimedThread,
        requestId: string,
        given: HostAnswer,
      ) {
        return yield* thread.prepareHost.pipe(
          Effect.flatMap((client) =>
            boundHostCall(client.AnswerRequest({ threadId: thread.id, requestId, answer: given })),
          ),
          Effect.mapError((error) =>
            Predicate.isTagged(error, "RequestNotWaiting")
              ? error
              : new ThreadError({ message: hostFailure(error) }),
          ),
        )
      })

      const unsent = Effect.fn("ThreadTurns.unsent")(function* (threadId: string) {
        const [saved] = yield* sql`
          SELECT message, images FROM thread_unsent_message WHERE thread_id = ${threadId}
        `.pipe(
          Effect.flatMap(decodeUnsent),
          Effect.tapError((cause) => Effect.logWarning("Couldn't read an unsent message", cause)),
          Effect.mapError(unsentFailure),
        )

        return saved ?? nothingUnsent
      })

      const saveUnsent = Effect.fn("ThreadTurns.saveUnsent")(function* (
        threadId: string,
        { message, images }: SentMessage,
      ) {
        yield* (
          isNothingUnsent({ message, images })
            ? sql`DELETE FROM thread_unsent_message WHERE thread_id = ${threadId}`
            : sql`
                INSERT INTO thread_unsent_message ${sql.insert({
                  thread_id: threadId,
                  message,
                  images: encodeImages(images),
                })}
                ON CONFLICT (thread_id) DO UPDATE SET message = excluded.message, images = excluded.images
              `
        ).pipe(
          Effect.tapError((cause) => Effect.logWarning("Couldn't save an unsent message", cause)),
          Effect.mapError(unsentFailure),
        )
      })

      const newThreadUnsent = Effect.gen(function* () {
        const [saved] = yield* sql`SELECT message, images FROM new_thread_unsent_message`.pipe(
          Effect.flatMap(decodeUnsent),
          Effect.tapError((cause) => Effect.logWarning("Couldn't read an unsent message", cause)),
          Effect.mapError(unsentFailure),
        )

        return saved ?? nothingUnsent
      }).pipe(Effect.withSpan("ThreadTurns.newThreadUnsent"))

      const saveNewThreadUnsent = Effect.fn("ThreadTurns.saveNewThreadUnsent")(function* ({
        message,
        images,
      }: SentMessage) {
        yield* newThreadUnsentLock.step("new", {
          check: Effect.void,
          save: () =>
            (isNothingUnsent({ message, images })
              ? sql`DELETE FROM new_thread_unsent_message`
              : sql`
                  INSERT INTO new_thread_unsent_message ${sql.insert({
                    singleton: 1,
                    message,
                    images: encodeImages(images),
                  })}
                  ON CONFLICT (singleton) DO UPDATE SET message = excluded.message, images = excluded.images
                `
            ).pipe(
              Effect.tapError((cause) =>
                Effect.logWarning("Couldn't save an unsent message", cause),
              ),
              Effect.mapError(unsentFailure),
            ),
          apply: () => Effect.void,
        })
      })

      const startOrQueue = (
        threadId: string,
        sent: MessageWithContext,
        feedback?: Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadError>,
      ) => withThread(threadId, transcripts.startOrQueue(threadId, sent, feedback))

      const turns = ThreadTurns.of({
        serve,
        whileIdle: (threadId, effect) =>
          withThread(
            threadId,
            Effect.gen(function* () {
              if ((yield* transcripts.runningTurn(threadId)) !== null)
                return yield* new ThreadBusy()

              return yield* effect
            }),
          ),
        send: Effect.fn("ThreadTurns.send")(function* (threadId, sent, feedback) {
          yield* refuseWhileWaiting(threadId)

          return yield* startOrQueue(threadId, sent, feedback)
        }),
        steer: Effect.fn("ThreadTurns.steer")(function* (thread, sent) {
          yield* refuseWhileWaiting(thread.id)

          if (!(yield* trySteer(thread, sent))) yield* startOrQueue(thread.id, sent)
        }),
        whenIdle: (threadId, effect) =>
          withThread(
            threadId,
            Effect.gen(function* () {
              if (!(yield* transcripts.idle(threadId))) return

              yield* effect(
                (turn, record) => transcripts.startIfIdle(threadId, turn, record),
                threadId,
              )
            }),
          ),
        sendQueued: (threadId, queuedId) =>
          withThread(threadId, transcripts.startQueued(threadId, queuedId)),
        stop,
        stopBackgroundTask,
        answer,
        unsent,
        saveUnsent,
        removeUnsent: (threadId) =>
          sql`DELETE FROM thread_unsent_message WHERE thread_id = ${threadId}`.pipe(
            Effect.asVoid,
            Effect.mapError(unsentFailure),
          ),
        newThreadUnsent,
        saveNewThreadUnsent,
      })

      return turns
    }),
  )
}
