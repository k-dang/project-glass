import { assert, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber, Ref, Semaphore } from "effect"
import { type Held, WriteLock } from "./writeLock"

interface Records {
  readonly database: Ref.Ref<ReadonlyArray<string>>
  readonly memory: Ref.Ref<ReadonlyArray<string>>
}

const records = Effect.gen(function* () {
  return {
    database: yield* Ref.make<ReadonlyArray<string>>([]),
    memory: yield* Ref.make<ReadonlyArray<string>>([]),
  } satisfies Records
})

const add = (ref: Ref.Ref<ReadonlyArray<string>>, entry: string) =>
  Ref.update(ref, (all) => [...all, entry])

const settleOnMain = (lock: Semaphore.Semaphore, r: Records, reached: Deferred.Deferred<void>) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      yield* add(r.database, "settled_at")
      yield* Deferred.succeed(reached, undefined)
      yield* Effect.yieldNow
      yield* add(r.memory, "settledByHand")
    }),
  )

const settleWithStep = (
  lock: WriteLock<"ThreadWrite">,
  r: Records,
  reached: Deferred.Deferred<void>,
  stop: Effect.Effect<void>,
) =>
  lock.step("thread-1", {
    check: Effect.void,
    save: () => add(r.database, "settled_at"),
    apply: () =>
      Deferred.succeed(reached, undefined).pipe(
        Effect.andThen(Effect.yieldNow),
        Effect.andThen(add(r.memory, "settledByHand")),
      ),
    after: () => stop,
  })

const interruptedAtGate = <E>(effect: Effect.Effect<void, E>, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect)

    yield* Deferred.await(reached)

    return yield* Fiber.interrupt(fiber)
  })

it.effect("main's shape: an interrupt between the two writes of a Settle leaves one", () =>
  Effect.gen(function* () {
    const r = yield* records
    const reached = yield* Deferred.make<void>()

    yield* interruptedAtGate(settleOnMain(Semaphore.makeUnsafe(1), r, reached), reached)

    assert.deepStrictEqual(yield* Ref.get(r.database), ["settled_at"])
    assert.deepStrictEqual(yield* Ref.get(r.memory), [])
  }),
)

it.effect("a Settle step lands both writes when interrupted between them", () =>
  Effect.gen(function* () {
    const r = yield* records
    const reached = yield* Deferred.make<void>()

    const exit = yield* Effect.exit(
      interruptedAtGate(
        settleWithStep(WriteLock.keyed("ThreadWrite"), r, reached, Effect.void),
        reached,
      ),
    )

    assert.isTrue(Exit.isSuccess(exit))
    assert.deepStrictEqual(yield* Ref.get(r.database), ["settled_at"])
    assert.deepStrictEqual(yield* Ref.get(r.memory), ["settledByHand"])
  }),
)

it.effect(
  "interrupting a Settle stuck stopping its Turn ends it, keeps the record, frees the lock",
  () =>
    Effect.gen(function* () {
      const r = yield* records
      const lock = WriteLock.keyed("ThreadWrite")
      const reached = yield* Deferred.make<void>()
      const stopping = yield* Deferred.make<void>()

      const fiber = yield* Effect.forkChild(
        settleWithStep(
          lock,
          r,
          reached,
          Deferred.succeed(stopping, undefined).pipe(Effect.andThen(Effect.never)),
        ),
      )

      yield* Deferred.await(stopping)
      yield* Fiber.interrupt(fiber)

      assert.deepStrictEqual(yield* Ref.get(r.memory), ["settledByHand"])
      assert.deepStrictEqual(yield* lock.activeKeys, [])
      yield* lock.step("thread-1", {
        check: Effect.void,
        save: () => Effect.void,
        apply: () => Effect.void,
      })
    }),
)

it.effect("a step waiting for the lock can be interrupted and writes nothing", () =>
  Effect.gen(function* () {
    const r = yield* records
    const lock = WriteLock.keyed("ThreadWrite")
    const holding = yield* Deferred.make<void>()

    const holder = yield* Effect.forkChild(
      lock.step("thread-1", {
        check: Deferred.succeed(holding, undefined).pipe(Effect.andThen(Effect.never)),
        save: () => Effect.void,
        apply: () => Effect.void,
      }),
    )

    yield* Deferred.await(holding)

    const waiter = yield* Effect.forkChild(
      lock.step("thread-1", {
        check: Effect.void,
        save: () => add(r.database, "waiter"),
        apply: () => Effect.void,
      }),
      { startImmediately: true },
    )

    yield* Fiber.interrupt(waiter)
    yield* Fiber.interrupt(holder)

    assert.deepStrictEqual(yield* Ref.get(r.database), [])
    assert.deepStrictEqual(yield* lock.activeKeys, [])
  }),
)

it.effect("a failed save leaves memory alone and surfaces the error", () =>
  Effect.gen(function* () {
    const r = yield* records

    const exit = yield* Effect.exit(
      WriteLock.keyed("ThreadWrite").step("thread-1", {
        check: Effect.void,
        save: () => Effect.fail("storage"),
        apply: () => add(r.memory, "settledByHand"),
      }),
    )

    assert.deepStrictEqual(exit, Exit.fail("storage"))
    assert.deepStrictEqual(yield* Ref.get(r.memory), [])
  }),
)

const derived = Effect.gen(function* () {
  return {
    ended: yield* Ref.make(false),
    running: yield* Ref.make(true),
    unseen: yield* Ref.make(false),
  }
})

const refresh = (d: Effect.Success<typeof derived>, reached: Deferred.Deferred<void>) =>
  Ref.set(d.running, false).pipe(
    Effect.andThen(Deferred.succeed(reached, undefined)),
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(Ref.set(d.unseen, true)),
  )

it.effect("main's shape: an interrupt after a Turn's row commits leaves its caches stale", () =>
  Effect.gen(function* () {
    const d = yield* derived
    const reached = yield* Deferred.make<void>()
    const lock = Semaphore.makeUnsafe(1)

    yield* interruptedAtGate(
      lock.withPermits(1)(Ref.set(d.ended, true).pipe(Effect.andThen(refresh(d, reached)))),
      reached,
    )

    assert.deepStrictEqual(
      [yield* Ref.get(d.ended), yield* Ref.get(d.running), yield* Ref.get(d.unseen)],
      [true, false, false],
    )
  }),
)

it.effect("a Turn transition step lands the row and every cache when interrupted between", () =>
  Effect.gen(function* () {
    const d = yield* derived
    const reached = yield* Deferred.make<void>()

    yield* interruptedAtGate(
      WriteLock.keyed("ThreadWrite").step("thread-1", {
        check: Effect.void,
        save: () => Ref.set(d.ended, true),
        apply: () => refresh(d, reached),
      }),
      reached,
    )

    assert.deepStrictEqual(
      [yield* Ref.get(d.ended), yield* Ref.get(d.running), yield* Ref.get(d.unseen)],
      [true, false, true],
    )
  }),
)

it.effect("exclusive runs one holder per key at a time and forgets the key once released", () =>
  Effect.gen(function* () {
    const lock = WriteLock.keyed("ThreadWrite")
    const log: Array<string> = []
    const release = yield* Deferred.make<void>()

    const first = yield* Effect.forkChild(
      lock.exclusive(
        "thread-1",
        Effect.gen(function* () {
          log.push("first start")
          yield* Deferred.await(release)
          log.push("first end")
        }),
      ),
      { startImmediately: true },
    )

    const second = yield* Effect.forkChild(
      lock.exclusive(
        "thread-1",
        Effect.sync(() => log.push("second")),
      ),
      { startImmediately: true },
    )

    assert.deepStrictEqual(log, ["first start"])
    assert.deepStrictEqual(yield* lock.activeKeys, ["thread-1"])

    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(first)
    yield* Fiber.join(second)

    assert.deepStrictEqual(log, ["first start", "first end", "second"])
    assert.deepStrictEqual(yield* lock.activeKeys, [])
  }),
)

it("exclusive provides no Held, so a guarded write helper does not type-check inside it", () => {
  const lock = WriteLock.keyed("ThreadWrite")
  const guardedWrite: Effect.Effect<void, never, Held<"ThreadWrite">> = Effect.void

  // @ts-expect-error Held<"ThreadWrite"> stays in R outside a step
  const unguarded: Effect.Effect<void> = lock.exclusive("thread-1", guardedWrite)

  assert.isDefined(unguarded)
})
