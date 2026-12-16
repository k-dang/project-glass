import { FailedRemoval, ThreadNotFound, type ThreadError } from "@glass/contracts"
import {
  Cause,
  Data,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect"
import type { SqlClient } from "effect/sql"
import type { WriteLock } from "./writeLock"
import type { PlacedThread, ThreadHosting } from "./Placement"
import { stopOnHost } from "./reviewHosting"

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
  readonly lock: WriteLock<"ThreadRows">
  readonly rowsKey: string
  readonly rows: SubscriptionRef.SubscriptionRef<ReadonlyArray<Row>>
  readonly saved: ReadonlyArray<PlacedThread>
  readonly find: (threadId: string) => Effect.Effect<PlacedThread, ThreadNotFound>
  readonly hostingOf: (row: PlacedThread) => ThreadHosting
  readonly forget: (threadId: string) => Effect.Effect<void, ThreadError>
  readonly storageFailure: () => ThreadError
}) {
  const { sql, lock, rowsKey, rows, find, hostingOf, forget, storageFailure } = services
  const scope = yield* Scope.Scope

  const held = yield* SubscriptionRef.make<ReadonlyMap<string, Held>>(
    new Map(services.saved.map((row) => [row.thread.id, { row, removal: Removal.Removing() }])),
  )

  const save = <A, E>(effect: Effect.Effect<A, E>, what: string) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logWarning(`Couldn't ${what}`, cause)),
      Effect.mapError(storageFailure),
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

    if (!stopped) yield* stopOnHost(hosting, row)
    yield* hosting.remove(row)
    yield* forget(threadId)

    // WARNING: The host can start a Turn delivered before the first stop, so stop it again once its Turns are gone.
    yield* stopOnHost(hosting, row)

    yield* save(sql`DELETE FROM thread WHERE id = ${threadId}`, "delete a removed Thread")
  })

  const finish = (row: PlacedThread, stopped = false) =>
    tearDown(row, stopped).pipe(
      Effect.tapCause((cause) => Effect.logWarning("Couldn't remove a Thread", cause)),
      Effect.onExit((exit) =>
        settle(
          row,
          Exit.isSuccess(exit)
            ? RemovalEvent.Finish()
            : RemovalEvent.Fail({ reason: removalFailure(exit.cause) }),
        ),
      ),
      Effect.forkIn(scope),
    )

  const begin = (threadId: string, stopped: boolean) =>
    lock.step(rowsKey, {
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
          ? save(
              sql`UPDATE thread SET removing = 1 WHERE id = ${threadId}`,
              "save that a Thread is being removed",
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

          return yield* finish(row, stopped)
        }),
    })

  return {
    begin,
    remove: (threadId: string) => begin(threadId, false).pipe(Effect.flatMap(Fiber.join)),
    resume: Effect.forEach(services.saved, (row) => finish(row), { concurrency: 1, discard: true }),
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
