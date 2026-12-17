import { FailedRemoval, ThreadNotFound, type ThreadError } from "@glass/contracts"
import {
  Cause,
  Data,
  Deferred,
  Effect,
  Exit,
  Option,
  PubSub,
  Result,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect"
import type { SqlClient } from "effect/sql"
import type { Stored } from "./storedOr"
import type { SingleWriteLock } from "./writeLock"
import type { PlacedThread, ThreadHosting } from "./Placement"
import { stopOnHost } from "./reviewHosting"
import { Issues } from "./Issues"
import { Transcripts } from "./Transcripts"
import { LeadNotes } from "./LeadNotes"
import { threadNotes } from "./FeedbackNotes"
import { unusedPinDeletes } from "./SkillPacks"
import { warn } from "./diagnosticLog"

export type Removal = Data.TaggedEnum<{
  Removing: {}
  Failed: { readonly reason: string }
}>

export const Removal = Data.taggedEnum<Removal>()

export type RemovalEvent = Data.TaggedEnum<{
  Remove: {}
  Finish: {}
  Fail: { readonly reason: string }
}>

export const RemovalEvent = Data.taggedEnum<RemovalEvent>()

export class RemovalRefused extends Data.TaggedError("RemovalRefused")<{}> {}

export const removalAfter = (
  removal: Option.Option<Removal>,
  event: RemovalEvent,
): Result.Result<Option.Option<Removal>, RemovalRefused> => {
  const removing = Option.exists(removal, Removal.$is("Removing"))

  return RemovalEvent.$match(event, {
    Remove: () =>
      removing
        ? Result.fail(new RemovalRefused())
        : Result.succeed(Option.some(Removal.Removing())),
    Finish: () => (removing ? Result.succeed(Option.none()) : Result.fail(new RemovalRefused())),
    Fail: ({ reason }) =>
      removing
        ? Result.succeed(Option.some(Removal.Failed({ reason })))
        : Result.fail(new RemovalRefused()),
  })
}

const sameFailedRemovals = Schema.toEquivalence(Schema.Array(FailedRemoval))

const removalFailure = (cause: Cause.Cause<ThreadError>) =>
  Cause.hasInterruptsOnly(cause)
    ? "Glass stopped before it finished removing this Thread."
    : Option.match(Cause.findErrorOption(cause), {
        onSome: ({ message }) => message,
        onNone: () => "Couldn't remove this Thread. Try again.",
      })

interface Held {
  readonly row: PlacedThread
  readonly removal: Removal
}

export const threadRemovals = Effect.fnUntraced(function* <Row extends PlacedThread>(services: {
  readonly sql: SqlClient.SqlClient
  readonly lock: SingleWriteLock<"ThreadRows">
  readonly rows: SubscriptionRef.SubscriptionRef<ReadonlyArray<Row>>
  readonly saved: ReadonlyArray<PlacedThread>
  readonly cancelPreparation: (threadId: string) => Effect.Effect<void>
  readonly find: (threadId: string) => Effect.Effect<PlacedThread, ThreadNotFound>
  readonly hostingOf: (row: PlacedThread) => ThreadHosting
  readonly stored: Stored<ThreadError>
}) {
  const { sql, lock, rows, find, hostingOf, stored } = services
  const issues = yield* Issues
  const transcripts = yield* Transcripts
  const leadNotes = yield* LeadNotes
  const scope = yield* Scope.Scope

  const removed = yield* PubSub.unbounded<ReadonlyArray<string>>()

  const held = yield* SubscriptionRef.make<ReadonlyMap<string, Held>>(
    new Map(services.saved.map((row) => [row.thread.id, { row, removal: Removal.Removing() }])),
  )

  const heldAfter = (all: ReadonlyMap<string, Held>, row: PlacedThread, event: RemovalEvent) => {
    const threadId = row.thread.id
    const current = Option.map(Option.fromNullishOr(all.get(threadId)), ({ removal }) => removal)

    return Result.map(removalAfter(current, event), (next) => {
      const left = new Map(all)

      if (Option.isSome(next)) left.set(threadId, { row, removal: next.value })
      else left.delete(threadId)

      return left
    })
  }

  const settle = (row: PlacedThread, event: RemovalEvent) =>
    SubscriptionRef.updateSome(held, (all) => Result.getSuccess(heldAfter(all, row, event)))

  const tearDown = Effect.fnUntraced(function* (row: PlacedThread, stopped: boolean) {
    const threadId = row.thread.id
    const hosting = hostingOf(row)

    yield* services.cancelPreparation(threadId)

    if (!stopped) yield* stopOnHost(hosting, row)
    yield* hosting.remove(row)
    yield* issues.removeOf(threadId, (deleteIssues) =>
      transcripts.remove(threadId, [
        sql`DELETE FROM thread_unsent_message WHERE thread_id = ${threadId}`,
        sql`DELETE FROM feedback_note WHERE owner = ${threadNotes(threadId)}`,
        sql`DELETE FROM thread_skill_pack WHERE thread_id = ${threadId}`,
        ...unusedPinDeletes(sql),
        sql`DELETE FROM started_thread WHERE thread_id = ${threadId} OR started_by = ${threadId}`,
        sql`DELETE FROM started_agent_review WHERE started_by = ${threadId}`,
        sql`DELETE FROM subscription
            WHERE subscriber = ${threadId} OR (source = 'glass' AND subject_key = ${threadId})`,
        sql`DELETE FROM thread_to_do WHERE thread_id = ${threadId}`,
        deleteIssues,
        sql`DELETE FROM lead_note WHERE lead_id = ${threadId}`,
        sql`DELETE FROM lead WHERE thread_id = ${threadId}`,
        sql`DELETE FROM thread_report WHERE thread_id = ${threadId}`,
        sql`DELETE FROM thread_picture WHERE thread_id = ${threadId}`,
        sql`INSERT INTO thread_cleanup (thread_id) VALUES (${threadId})`,
        sql`DELETE FROM thread WHERE id = ${threadId}`,
      ]),
    )
    yield* PubSub.publish(removed, [threadId])
    yield* leadNotes.removed
  })

  const finish = (row: PlacedThread, stopped = false) =>
    tearDown(row, stopped).pipe(
      Effect.tapCause((cause) => warn("Couldn't remove a Thread", cause)),
      Effect.onExit((exit) =>
        settle(
          row,
          Exit.isSuccess(exit)
            ? RemovalEvent.Finish()
            : RemovalEvent.Fail({ reason: removalFailure(exit.cause) }),
        ),
      ),
    )

  const publish = (threadId: string, ready: Deferred.Deferred<PlacedThread>) =>
    lock.step({
      check: Effect.gen(function* () {
        const active = yield* find(threadId).pipe(Effect.option)
        const all = yield* SubscriptionRef.get(held)
        const found = Option.orElse(active, () => Option.fromNullishOr(all.get(threadId)?.row))

        if (Option.isNone(found)) return yield* new ThreadNotFound({ threadId })

        if (Result.isFailure(heldAfter(all, found.value, RemovalEvent.Remove())))
          return yield* new ThreadNotFound({ threadId })

        return { active, row: found.value }
      }),
      save: ({ active }) =>
        Option.isSome(active)
          ? sql`UPDATE thread SET removing = 1 WHERE id = ${threadId}`.pipe(
              stored("save that a Thread is being removed"),
            )
          : Effect.void,
      apply: ({ row }) =>
        Effect.gen(function* () {
          yield* lock.held

          yield* SubscriptionRef.update(held, (all) =>
            Result.getOrThrow(heldAfter(all, row, RemovalEvent.Remove())),
          )
          yield* SubscriptionRef.update(rows, (current) =>
            current.filter(({ thread }) => thread.id !== threadId),
          )

          yield* Deferred.succeed(ready, row)
        }),
    })

  const begin = (threadId: string, stopped: boolean) =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<PlacedThread>()

      return yield* Effect.acquireUseRelease(
        Deferred.await(ready).pipe(
          Effect.flatMap((row) => finish(row, stopped)),
          Effect.forkIn(scope, { uninterruptible: false }),
        ),
        (job) => publish(threadId, ready).pipe(Effect.as(job)),
        () => Deferred.interrupt(ready),
      )
    })

  return {
    begin,
    watchCleanup: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const live = yield* PubSub.subscribe(removed)

          const saved = yield* sql<{
            threadId: string
          }>`SELECT thread_id AS threadId FROM thread_cleanup`.pipe(stored("read removed Threads"))

          return Stream.concat(
            Stream.make(saved.map(({ threadId }) => threadId)),
            Stream.fromSubscription(live),
          )
        }),
      ),
    cleaned: (threadId: string) =>
      lock.step({
        check: Effect.void,
        save: () =>
          sql`DELETE FROM thread_cleanup WHERE thread_id = ${threadId}`.pipe(
            stored("finish cleaning up a removed Thread"),
          ),
        apply: () => Effect.void,
      }),
    resume: Effect.forEach(services.saved, (row) => finish(row).pipe(Effect.forkIn(scope)), {
      concurrency: 1,
      discard: true,
    }),
    watchFailed: () =>
      SubscriptionRef.changes(held).pipe(
        Stream.map((all) =>
          Array.from(all.values()).flatMap(({ row, removal }) =>
            Removal.$is("Failed")(removal)
              ? [new FailedRemoval({ thread: row.thread, reason: removal.reason })]
              : [],
          ),
        ),
        Stream.changesWith(sameFailedRemovals),
      ),
  }
})
