import { assert, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Ref } from "effect"
import {
  SqlStepGate,
  SqlTransactionGate,
  TranscriptRemoveProbe,
  threadServicesFixture,
} from "../test/threadServicesFixture"
import { eventually } from "../test/eventually"
import { until } from "../test/until"

const pausedAt = Effect.fnUntraced(function* (statement: RegExp) {
  const held = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const resume = Deferred.succeed(release, undefined).pipe(Effect.asVoid)
  yield* Effect.addFinalizer(() => resume)

  const fixture = yield* threadServicesFixture.pipe(
    Effect.provideService(SqlStepGate, { statement, held, release, writes: yield* Ref.make(0) }),
  )

  return { ...fixture, held: Deferred.await(held), resume }
})

it.live(
  "publishes a Thread with its first Turn only after commit, even if the creator leaves",
  () =>
    Effect.gen(function* () {
      const f = yield* pausedAt(/^INSERT INTO thread_turn\b/)
      const creating = yield* Effect.forkChild(f.create())

      yield* f.held
      const beforeCommit = yield* until(f.threads.watch())

      const canceled = yield* Effect.forkChild(Fiber.interrupt(creating), {
        startImmediately: true,
      })

      yield* f.resume
      yield* Fiber.join(canceled)

      const { threadId } = yield* f.started

      assert.isEmpty(beforeCommit)
      assert.isEmpty(f.discarded)
      assert.deepStrictEqual(
        (yield* until(f.threads.watch())).map(({ id }) => id),
        [threadId],
      )
      assert.lengthOf(yield* f.sql`SELECT id FROM thread_turn WHERE thread_id = ${threadId}`, 1)
    }),
)

it.live("only the committed removal survives cancellation while another waits on the rows", () =>
  Effect.gen(function* () {
    const f = yield* pausedAt(/^UPDATE thread SET removing = 1/)
    const first = yield* f.create()
    yield* f.started
    const second = yield* f.create()
    yield* f.started
    const removing = yield* Effect.forkChild(f.threads.remove(first.id))
    yield* f.held

    const waiting = yield* Deferred.make<void>()

    const next = yield* Effect.forkChild(
      f.threads.removeIf(second.id, Deferred.succeed(waiting, undefined), true),
    )

    yield* Deferred.await(waiting)
    yield* Fiber.interrupt(next)
    const canceled = yield* Effect.forkChild(Fiber.interrupt(removing), { startImmediately: true })
    yield* f.resume
    yield* Fiber.join(canceled)
    yield* eventually(
      Effect.gen(function* () {
        assert.deepStrictEqual(
          (yield* f.sql`SELECT id FROM thread`).map((row) => row.id),
          [second.id],
        )
      }),
    )
  }),
)

it.live("forgets a Thread while a message is being saved to its transcript", () =>
  Effect.gen(function* () {
    const writerParked = yield* Deferred.make<void>()
    const releaseWriter = yield* Deferred.make<void>()
    const removeEntered = yield* Deferred.make<void>()
    const connectionBeforeRemove = yield* Deferred.make<void>()
    const phase = yield* Ref.make<"off" | "catch" | "parked" | "done">("off")

    const entering = Effect.gen(function* () {
      const current = yield* Ref.get(phase)

      if (current === "catch") {
        yield* Ref.set(phase, "parked")
        yield* Deferred.succeed(writerParked, undefined)
        yield* Deferred.await(releaseWriter)
        yield* Ref.set(phase, "done")

        return
      }

      if (current === "parked" && !(yield* Deferred.isDone(removeEntered))) {
        yield* Deferred.succeed(connectionBeforeRemove, undefined)

        return yield* Effect.never
      }
    })

    yield* Effect.addFinalizer(() => Deferred.succeed(releaseWriter, undefined).pipe(Effect.asVoid))

    const f = yield* threadServicesFixture.pipe(
      Effect.provideService(SqlTransactionGate, { entering }),
      Effect.provideService(TranscriptRemoveProbe, { entered: removeEntered }),
    )

    const thread = yield* f.create()
    yield* f.started
    yield* Ref.set(phase, "catch")

    const writer = yield* Effect.forkChild(
      f.transcripts.startOrQueue(thread.id, {
        message: "Save this too",
        images: [],
        context: null,
      }),
    )

    yield* Deferred.await(writerParked)

    const removal = yield* Effect.forkChild(f.threads.remove(thread.id), {
      startImmediately: true,
    })

    const winner = yield* Deferred.await(connectionBeforeRemove).pipe(
      Effect.as("crossed" as const),
      Effect.race(Deferred.await(removeEntered).pipe(Effect.as("entered" as const))),
    )

    if (winner === "crossed") yield* Fiber.interrupt(removal)

    yield* Deferred.succeed(releaseWriter, undefined)
    const saved = yield* Fiber.join(writer)

    if (winner === "entered") yield* Fiber.join(removal)

    assert.equal(winner, "entered")
    assert.equal(saved, "queued")
    assert.isEmpty(yield* f.sql`SELECT id FROM thread WHERE id = ${thread.id}`)
    assert.isEmpty(yield* f.sql`SELECT id FROM thread_turn WHERE thread_id = ${thread.id}`)
    assert.isEmpty(
      yield* f.sql`SELECT id FROM thread_queued_message WHERE thread_id = ${thread.id}`,
    )
  }),
)

it.live("drains an admitted delivery before checking whether a Thread can be removed", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const acceptance = yield* f.holdAcceptance
    const thread = yield* f.create()

    yield* f.started

    const removal = yield* Effect.forkChild(
      f.threads.removeIf(thread.id, Deferred.isDone(acceptance), false),
      { startImmediately: true },
    )

    yield* Deferred.succeed(acceptance, undefined)
    assert.equal(yield* Fiber.join(removal), "removed")
    assert.isEmpty(yield* f.sql`SELECT id FROM thread WHERE id = ${thread.id}`)
  }),
)
