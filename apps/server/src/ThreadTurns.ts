import {
  type AgentHarness,
  type Turn,
  ThreadBusy,
  ThreadError,
  type FeedbackNote,
  holdsTurn,
  isAsync,
  isNothingUnsent,
  mentionedToDoIds,
  type MessageDelivery,
  type MessageWithContext,
  nothingUnsent,
  type HostAnswer,
  RequestNotWaiting,
  RequestWaiting,
  type SentMessage,
  type SteerDelivery,
  ToDo,
  type TurnContext,
  withContextOf,
} from "@glass/contracts"
import {
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect"
import { SqlClient } from "effect/sql"
import type { DeliveredTurn } from "./agentHost/deliveredMessage"
import type { TurnSettings } from "./agentHost/protocol"
import { type OwedWork, textWithGivenBack } from "./cutOffTurns"
import { handoffBlocks } from "./handoff"
import { boundHostCall, HOST_CONTROL_DEADLINE } from "./hostControl"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"
import { type HostCallError, type HostClient, hostFailure, replyLost } from "./Placement"
import { type FailedSetup, type LeadMandate, prompt } from "./prompt"
import { ToDos } from "./ToDos"
import {
  encodeImages,
  type IdleTurn,
  type StartedTurn,
  StoredMessage,
  Transcripts,
} from "./Transcripts"
import { staysQueuedUntilTaken } from "./threadState"
import type { TurnEvent } from "./turnState"
import { annotateUnit, withUnit } from "./wideEvents"
import { warn } from "./diagnosticLog"

const threadLock = WriteLock.keyed("ThreadTurns.thread")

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

interface Started {
  readonly leftOut: Turn | null
  readonly fresh: boolean
}

export interface ClaimedThread {
  readonly id: string
  readonly withDelivery: (deliver: Effect.Effect<Delivery>) => Effect.Effect<Delivery, ThreadError>
  readonly ensureStarted: (client: ThreadHost) => Effect.Effect<Started, HostCallError>
  readonly harness: AgentHarness
  readonly settings: TurnSettings
  readonly mandate: Effect.Effect<LeadMandate | null, ThreadError>
  readonly setUp: (turnId: string) => Effect.Effect<FailedSetup | null, ThreadError>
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

export type Delivery = "dispatched" | "superseded" | "failed"

export type StartIdle = (
  turn: IdleTurn,
  record: (turnId: string) => Effect.Effect<void, ThreadError>,
) => Effect.Effect<void, ThreadError>

export type IdleWork<E> = (start: StartIdle, owed: OwedWork) => Effect.Effect<void, E>

type StartedMessage = Pick<Turn, "message" | "images" | "context" | "feedback">

interface Prepared {
  readonly client: ThreadHost
  readonly message: DeliveredTurn
}

const decodeUnsent = Schema.decodeUnknownEffect(Schema.Array(StoredMessage))

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't read or save your unsent message. Try again." }),
)

const refused = (error: HostCallError): TurnEvent => ({
  type: "refused",
  reason: hostFailure(error),
})

const startFailure = (error: HostCallError): TurnEvent => {
  if (replyLost(error)) return { type: "deliveryLost" }

  return Predicate.isTagged(error, "HostThreadError") && error.agentBusy
    ? { type: "busy" }
    : refused(error)
}

export const onlyDuringItsTurn = () =>
  new ThreadError({
    message: "Only the Turn that runs now can hand the Thread over, and it has ended.",
  })

const steerReplyLost = () =>
  new ThreadError({
    message:
      "Glass lost touch with the agent while steering, so it may already have your message. If it isn't in the Turn or Queued once the Turn ends, send it again.",
  })

const stopOn = (client: ThreadHost, threadId: string, turnId: string) =>
  boundHostCall(client.StopTurn({ threadId, turnId })).pipe(
    Effect.tapError((cause) => warn("Couldn't stop a Turn", cause)),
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
    readonly handOff: <A, E>(
      threadId: string,
      turnId: string,
      sent: MessageWithContext,
      switchHarness: Effect.Effect<A, E>,
    ) => Effect.Effect<void, E | RequestWaiting | ThreadError>
    readonly send: (
      threadId: string,
      message: MessageWithContext,
      feedback?: Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadError>,
      messageId?: string,
    ) => Effect.Effect<MessageDelivery, RequestWaiting | ThreadError>
    readonly steer: (
      thread: ClaimedThread,
      message: MessageWithContext,
    ) => Effect.Effect<SteerDelivery, RequestWaiting | ThreadError>
    readonly whenIdle: <E>(
      threadId: string,
      effect: IdleWork<E>,
    ) => Effect.Effect<void, E | ThreadError>
    readonly sendQueued: (
      thread: ClaimedThread,
      queuedId: string,
    ) => Effect.Effect<void, ThreadBusy | RequestWaiting | ThreadError>
    readonly stop: (thread: ClaimedThread) => Effect.Effect<void, ThreadError>
    readonly stopAndWait: (thread: ClaimedThread) => Effect.Effect<boolean, ThreadError>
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
      const lastStopped = new Map<string, string>()

      const delivered = Effect.fnUntraced(function* <Context extends TurnContext>(
        threadId: string,
        sent: SentMessage & { readonly context: Context | null },
        told: {
          readonly feedback: ReadonlyArray<FeedbackNote>
          readonly mandate: LeadMandate | null
          readonly leftOut: Turn | null
          readonly handoff: ReadonlyArray<string>
          readonly failedSetup: FailedSetup | null
        } = { feedback: [], mandate: null, leftOut: null, handoff: [], failedSetup: null },
      ) {
        if (Predicate.isTagged(sent.context, "AgentReview"))
          return {
            ...withContextOf(sent),
            mentionedImages: [],
            prompt: { written: "", blocks: [sent.message] },
          }

        const ids = mentionedToDoIds(textWithGivenBack(sent))

        const listed =
          ids.length === 0
            ? []
            : yield* toDos.list().pipe(
                Effect.tapError((cause) => warn("Couldn't read mentioned To-dos", cause)),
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
              Effect.tapError((cause) => warn("Couldn't read a mentioned To-do's images", cause)),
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
            { threadId, context: sent.context, ...told },
          ),
        }
      })

      const settleUndelivered = (threadId: string, turnId: string, event: TurnEvent) =>
        Effect.gen(function* () {
          const change = yield* transcripts.advance(threadId, turnId, event)

          return change === null || change.before.phase === "ended"
            ? ("superseded" as const satisfies Delivery)
            : ("failed" as const satisfies Delivery)
        }).pipe(
          Effect.catch((cause) =>
            warn("Couldn't settle an undelivered Turn", cause).pipe(
              Effect.as("failed" as const satisfies Delivery),
            ),
          ),
        )

      const dispatch = (thread: ClaimedThread, turnId: string, { client, message }: Prepared) =>
        Effect.gen(function* () {
          const threadId = thread.id

          const handed = yield* withThread(
            threadId,
            transcripts.advance(threadId, turnId, {
              type: "handOver",
              ranOn: { harness: thread.harness, model: thread.settings.model },
            }),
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
              if (started !== "accepted")
                return yield* settleUndelivered(threadId, turnId, startFailure(started)).pipe(
                  Effect.tap(() => stopOn(client, threadId, turnId)),
                )

              if ((yield* transcripts.runningTurn(threadId)) === turnId)
                return "dispatched" as const satisfies Delivery

              yield* stopOn(client, threadId, turnId)

              return "superseded" as const satisfies Delivery
            }),
          )
        })

      const deliver = (thread: ClaimedThread, turnId: string, sent: StartedMessage) => {
        const failed = (error: HostCallError) =>
          Effect.yieldNow.pipe(Effect.andThen(settleUndelivered(thread.id, turnId, refused(error))))

        const start = (client: ThreadHost, failedSetup: FailedSetup | null) =>
          Effect.all([thread.ensureStarted(client), thread.mandate], {
            concurrency: "unbounded",
          }).pipe(
            Effect.flatMap(([{ leftOut, fresh }, mandate]) =>
              transcripts.unseenTurns(thread.id, turnId, { harness: thread.harness, fresh }).pipe(
                Effect.flatMap((unseen) =>
                  delivered(thread.id, sent, {
                    feedback: sent.feedback,
                    mandate,
                    leftOut,
                    handoff:
                      unseen === null ? [] : handoffBlocks(thread.id, thread.harness, unseen),
                    failedSetup,
                  }),
                ),
              ),
            ),
            Effect.flatMap((message) => dispatch(thread, turnId, { client, message })),
            Effect.catch(failed),
            thread.withDelivery,
          )

        return thread.setUp(turnId).pipe(
          Effect.flatMap((failedSetup) =>
            thread.prepareHost.pipe(
              Effect.flatMap((client) =>
                transcripts
                  .runningTurn(thread.id)
                  .pipe(
                    Effect.flatMap((running) =>
                      running === turnId
                        ? start(client, failedSetup)
                        : Effect.succeed("superseded" as const satisfies Delivery),
                    ),
                  ),
              ),
            ),
          ),
          Effect.catch(failed),
          Effect.tap((delivery) =>
            annotateUnit({ thread_id: thread.id, turn_id: turnId, delivery }),
          ),
          withUnit("ThreadTurns.deliver"),
        )
      }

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
            Effect.catch((error) =>
              settleUndelivered(threadId, turnId, { type: "refused", reason: error.message }),
            ),
          )

        const started = yield* transcripts.subscribeStarted.pipe(Scope.provide(scope))

        yield* lost.pipe(
          Stream.runForEach((threadIds) =>
            transcripts
              .advanceThreads(threadIds, { type: "notOnHost" })
              .pipe(Effect.catch((cause) => warn("Couldn't cut off Turns", cause))),
          ),
          Effect.forkIn(scope),
        )

        const before = yield* transcripts.unfinishedTurns.pipe(Effect.orDie)

        const { kept, gone } = yield* restarted

        const restart = (threadIds: ReadonlyArray<string>, event: TurnEvent) =>
          Effect.forEach(
            before.filter(({ threadId }) => threadIds.includes(threadId)),
            ({ threadId, turnId }) => transcripts.advance(threadId, turnId, event),
            { concurrency: 1, discard: true },
          )

        yield* restart([...kept, ...gone], { type: "glassRestarted" }).pipe(
          Effect.andThen(restart(gone, { type: "notOnHost" })),
          Effect.orDie,
        )

        yield* started.pipe(Stream.runForEach(deliverStarted), Effect.forkIn(scope))
      })

      const refuseWhileWaiting = (threadId: string) =>
        transcripts.waitingNow.pipe(
          Effect.flatMap((waiting) =>
            (waiting.get(threadId) ?? []).some(({ part }) => holdsTurn(part))
              ? new RequestWaiting()
              : Effect.void,
          ),
        )

      const trySteer = (thread: ClaimedThread, sent: MessageWithContext) =>
        Effect.gen(function* () {
          const threadId = thread.id

          if ((yield* transcripts.runningTurn(threadId)) === null) return false

          const running = yield* thread.connectedHost

          if (Option.isNone(running)) return false

          const message = yield* delivered(threadId, sent)

          return yield* boundHostCall(running.value.Steer({ threadId, ...message })).pipe(
            Effect.as(true),
            Effect.tapError((cause) => warn("Couldn't Steer a Turn", cause)),
            Effect.catch((error) =>
              replyLost(error) ||
              Predicate.isTagged(error, "ThreadError") ||
              (Predicate.isTagged(error, "HostThreadError") && error.deliveryUncertain)
                ? Effect.fail(steerReplyLost())
                : Effect.succeed(false),
            ),
          )
        })

      const stop = Effect.fn("ThreadTurns.stop")(function* (thread: ClaimedThread) {
        const threadId = thread.id

        return yield* withThread(
          threadId,
          Effect.gen(function* () {
            const runningId = yield* transcripts.runningTurn(threadId)

            if (runningId === null) return null

            lastStopped.set(threadId, runningId)

            const change = yield* transcripts.advance(threadId, runningId, { type: "stop" })

            if (change?.after.phase === "stopping" && !(yield* stopHost(thread, runningId)))
              yield* transcripts.advance(threadId, runningId, { type: "notOnHost" })

            return runningId
          }),
        )
      })

      const turnEnds = (threadId: string, turnId: string) =>
        transcripts.turnOver(threadId, turnId).pipe(
          Effect.timeoutOrElse({
            duration: HOST_CONTROL_DEADLINE,
            orElse: () =>
              Effect.fail(
                new ThreadError({
                  message:
                    "Glass asked the Thread to stop, but its Turn hasn't ended yet. Stop it again before you send it new work.",
                }),
              ),
          }),
        )

      const stopAndWait = Effect.fn("ThreadTurns.stopAndWait")(function* (thread: ClaimedThread) {
        const turnId = yield* stop(thread)

        if (turnId === null) return false

        yield* turnEnds(thread.id, turnId)

        return true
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

      const answerAsync = Effect.fnUntraced(function* (
        thread: ClaimedThread,
        requestId: string,
        given: HostAnswer,
      ) {
        const queued = yield* withThread(
          thread.id,
          transcripts.answerAsync(thread.id, requestId, given),
        )

        if (queued !== null) yield* trySteer(thread, withContextOf(queued)).pipe(Effect.ignore)
      })

      const answer = Effect.fn("ThreadTurns.answer")(function* (
        thread: ClaimedThread,
        requestId: string,
        given: HostAnswer,
      ) {
        const asked = yield* transcripts.waitingRequest(thread.id, requestId)

        if (asked === undefined) return yield* new RequestNotWaiting()

        if (isAsync(asked))
          return yield* answerAsync(thread, requestId, given).pipe(
            Effect.forkIn(scope),
            Effect.flatMap(Fiber.join),
          )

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
        `.pipe(Effect.flatMap(decodeUnsent), stored("read an unsent message"))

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
        ).pipe(stored("save an unsent message"))
      })

      const startOrQueue = (
        threadId: string,
        sent: MessageWithContext,
        feedback?: Effect.Effect<ReadonlyArray<FeedbackNote>, ThreadError>,
        messageId?: string,
      ) => withThread(threadId, transcripts.startOrQueue(threadId, sent, feedback, messageId))

      const sendQueued = Effect.fn("ThreadTurns.sendQueued")(function* (
        thread: ClaimedThread,
        queuedId: string,
      ) {
        yield* refuseWhileWaiting(thread.id)

        const queued = yield* withThread(thread.id, transcripts.sendQueued(thread.id, queuedId))

        if (queued === null) return

        const sent = withContextOf(queued)
        const steered = yield* Effect.result(trySteer(thread, sent))

        if (staysQueuedUntilTaken(queued) || (Result.isSuccess(steered) && steered.success)) return

        yield* withThread(
          thread.id,
          Effect.suspend(() =>
            transcripts.returnSteer(thread.id, sent, {
              mayHaveArrived: Result.isFailure(steered),
              stoppedTurn: lastStopped.get(thread.id) ?? null,
            }),
          ),
        )

        if (Result.isFailure(steered))
          yield* new ThreadError({
            message:
              "Glass couldn't confirm that the agent took your message, so it's Queued again. If it also shows in the Turn, cancel the Queued one.",
          })
      })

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
        handOff: (threadId, turnId, sent, switchHarness) =>
          refuseWhileWaiting(threadId).pipe(
            Effect.andThen(
              withThread(
                threadId,
                transcripts.queueHandoff(threadId, turnId, sent).pipe(
                  Effect.filterOrFail((queued) => queued, onlyDuringItsTurn),
                  Effect.andThen(switchHarness),
                  Effect.asVoid,
                ),
              ),
            ),
          ),
        send: Effect.fn("ThreadTurns.send")(function* (threadId, sent, feedback, messageId) {
          yield* refuseWhileWaiting(threadId)

          return yield* startOrQueue(threadId, sent, feedback, messageId)
        }),
        steer: Effect.fn("ThreadTurns.steer")(function* (thread, sent) {
          yield* refuseWhileWaiting(thread.id)

          return (yield* trySteer(thread, sent)) ? "steered" : yield* startOrQueue(thread.id, sent)
        }),
        whenIdle: (threadId, effect) =>
          withThread(
            threadId,
            Effect.gen(function* () {
              if ((yield* transcripts.runningTurn(threadId)) !== null) return

              const owed = yield* transcripts.owedWork(threadId)

              const aheadOfQueued = owed.due === "aheadOfQueued"

              if (!aheadOfQueued && !(yield* transcripts.idle(threadId))) return

              yield* effect(
                (turn, record) => transcripts.startIfIdle(threadId, turn, record, aheadOfQueued),
                owed,
              )
            }),
          ),
        sendQueued: (thread, queuedId) =>
          sendQueued(thread, queuedId).pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join)),
        stop: (thread) => Effect.asVoid(stop(thread)),
        stopAndWait,
        stopBackgroundTask,
        answer,
        unsent,
        saveUnsent,
      })

      return turns
    }),
  )
}
