import { type Thread, ThreadError, type ThreadNotFound } from "@glass/contracts"
import { DateTime, Effect, Fiber, Schema, Scope, Stream, SubscriptionRef } from "effect"
import type { SqlClient } from "effect/sql"
import { warn } from "./diagnosticLog"
import type { PlacedThread, ThreadHosting } from "./Placement"
import type { Stored } from "./storedOr"
import { Subscriptions } from "./Subscriptions"
import { isPutAway } from "./threadStanding"
import { type ClaimedThread, ThreadTurns } from "./ThreadTurns"
import { Transcripts } from "./Transcripts"
import type { WriteLock } from "./writeLock"

const STOPS_AT_ONCE = 4

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

type Moments = SubscriptionRef.SubscriptionRef<ReadonlyMap<string, DateTime.Utc>>

export const threadSettling = Effect.fnUntraced(function* <Row extends PlacedThread>(services: {
  readonly sql: SqlClient.SqlClient
  readonly lock: WriteLock<"ThreadWrite">
  readonly rows: SubscriptionRef.SubscriptionRef<ReadonlyArray<Row>>
  readonly settledByHand: Moments
  readonly keptGoing: Moments
  readonly find: (threadId: string) => Effect.Effect<PlacedThread, ThreadNotFound>
  readonly hostingOf: (row: PlacedThread) => ThreadHosting
  readonly threadOf: (row: PlacedThread) => ClaimedThread
  readonly stored: Stored<ThreadError>
}) {
  const { sql, lock, rows, settledByHand, keptGoing, find, hostingOf, threadOf, stored } = services
  const subscriptions = yield* Subscriptions
  const transcripts = yield* Transcripts
  const turns = yield* ThreadTurns
  const scope = yield* Scope.Scope

  const idsWhere = (matches: (thread: Thread) => boolean) =>
    SubscriptionRef.get(rows).pipe(
      Effect.map((all) => all.flatMap(({ thread }) => (matches(thread) ? [thread.id] : []))),
    )

  const putAwayNow = Effect.gen(function* () {
    const settled = yield* SubscriptionRef.get(settledByHand)
    const kept = yield* SubscriptionRef.get(keptGoing)

    const askedIn = new Map(
      (yield* SubscriptionRef.get(rows)).flatMap(({ thread: { id, sideChat } }) =>
        sideChat === null ? [] : [[id, sideChat.of]],
      ),
    )

    return (threadId: string) => {
      const owner = askedIn.get(threadId) ?? threadId
      const settledAt = settled.get(owner)

      return [owner, threadId].every((id) =>
        isPutAway({ settledByHand: settledAt, keptGoing: kept.get(id) }),
      )
    }
  })

  const isSettledLead = Effect.fnUntraced(function* (threadId: string) {
    const leads = yield* idsWhere(({ id, lead }) => id === threadId && lead !== null)

    return leads.length > 0 && (yield* putAwayNow)(threadId)
  })

  const refuseFromSettledLead = (leadId: string) =>
    isSettledLead(leadId).pipe(
      Effect.filterOrFail(
        (isSettled) => !isSettled,
        () =>
          new ThreadError({
            message:
              "The user settled you, so you can't start or message Threads until they write to you.",
          }),
      ),
    )

  const whileLeadGoes = <A, E, R>(leadId: string, effect: Effect.Effect<A, E, R>) =>
    lock.exclusive(leadId, refuseFromSettledLead(leadId).pipe(Effect.andThen(effect)))

  const stopWork = Effect.fnUntraced(function* (row: PlacedThread) {
    const thread = threadOf(row)

    yield* turns.stop(thread)

    yield* Effect.forEach(
      yield* transcripts.backgroundTasks(thread.id),
      ({ taskId }) =>
        turns
          .stopBackgroundTask(thread, taskId)
          .pipe(
            Effect.catch((cause) => warn("Couldn't stop a background task while settling", cause)),
          ),
      { concurrency: STOPS_AT_ONCE, discard: true },
    )

    yield* transcripts.dismissQuestions(thread.id)
  })

  const stopIfPutAway = (threadId: string) =>
    lock.exclusive(
      threadId,
      Effect.gen(function* () {
        const row = (yield* SubscriptionRef.get(rows)).find(({ thread }) => thread.id === threadId)

        if (row !== undefined && (yield* putAwayNow)(threadId)) yield* stopWork(row)
      }),
    )

  const withSideChats = (threadIds: ReadonlyArray<string>) =>
    idsWhere(({ id, sideChat }) => threadIds.includes(sideChat?.of ?? id))

  const settledMoment = Effect.fnUntraced(function* (threadIds: ReadonlyArray<string>) {
    const kept = yield* SubscriptionRef.get(keptGoing)
    const now = yield* DateTime.now

    return threadIds.reduce((latest, id) => {
      const at = kept.get(id)

      return at === undefined ? latest : DateTime.max(latest, DateTime.add(at, { milliseconds: 1 }))
    }, now)
  })

  const settle = Effect.fn("Threads.settle")(function* (
    threadId: string,
    isSettled: (startedId: string) => Effect.Effect<boolean>,
  ) {
    const save = lock.step(threadId, {
      check: Effect.gen(function* () {
        const { thread } = yield* find(threadId)

        if (thread.sideChat !== null)
          return yield* new ThreadError({ message: "A side chat isn't settled." })

        const started =
          thread.lead === null ? [] : yield* idsWhere(({ startedBy }) => startedBy === threadId)

        const going = yield* Effect.filter(
          started,
          (id) => isSettled(id).pipe(Effect.map((settled) => !settled)),
          { concurrency: 1 },
        )

        return [threadId, ...going]
      }),
      save: (ids) =>
        Effect.gen(function* () {
          const at = yield* settledMoment(yield* withSideChats(ids))

          yield* subscriptions.endAll(ids)
          yield* sql`
            UPDATE thread SET settled_at = ${DateTime.formatIso(at)} WHERE ${sql.in("id", ids)}
          `

          return at
        }).pipe(sql.withTransaction, stored("settle a Thread")),
      apply: (ids, at) =>
        Effect.gen(function* () {
          yield* lock.held
          yield* SubscriptionRef.update(
            settledByHand,
            (current) => new Map([...current, ...ids.map((id) => [id, at] as const)]),
          )

          return ids
        }),
    })

    const saveAndStop = Effect.gen(function* () {
      const stopping = yield* withSideChats(yield* save)

      const [, failed] = yield* Effect.partition(stopping, stopIfPutAway, {
        concurrency: STOPS_AT_ONCE,
      })

      if (failed[0] !== undefined) return yield* Effect.fail(failed[0])
    })

    yield* saveAndStop.pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join))
  })

  const stopPutAwayWork = Stream.zipLatestAll(
    transcripts.running,
    transcripts.backgroundActivity,
    transcripts.waiting,
  ).pipe(
    Stream.mapEffect(([running, backgroundActivity, waiting]) =>
      Effect.map(putAwayNow, (putAway) =>
        [...running, ...backgroundActivity.keys(), ...waiting.keys()].filter(putAway).toSorted(),
      ),
    ),
    Stream.changesWith(sameIds),
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.runForEach((ids) =>
      Effect.forEach(
        new Set(ids),
        (id) =>
          find(id).pipe(
            Effect.flatMap((row) => hostingOf(row).hostIfPrepared(row)),
            Effect.andThen(stopIfPutAway(id)),
            Effect.catch((cause) => warn("Couldn't stop a Settled Thread's work", cause)),
          ),
        { concurrency: STOPS_AT_ONCE, discard: true },
      ),
    ),
  )

  return { isSettledLead, refuseFromSettledLead, whileLeadGoes, settle, stopPutAwayWork }
})
