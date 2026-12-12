import { assert, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Ref } from "effect"
import {
  SqlTransactionGate,
  TranscriptRemoveProbe,
  threadServicesFixture,
} from "../test/threadServicesFixture"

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
        yield* Effect.never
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
