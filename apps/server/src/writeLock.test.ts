import { assert, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber, Ref, Semaphore } from "effect"
import { type Held, WriteLock } from "./writeLock"

interface Records {
  readonly database: Ref.Ref<ReadonlyArray<string>>
  readonly memory: Ref.Ref<ReadonlyArray<string>>
}

let locksMade = 0

const newLock = (): WriteLock<string> => WriteLock.keyed<string>(`TestLock${(locksMade += 1)}`)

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
  lock: WriteLock<string>,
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

    yield* Fiber.interrupt(fiber)

    return yield* Fiber.await(fiber)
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

    const exit = yield* interruptedAtGate(
      settleWithStep(newLock(), r, reached, Effect.void),
      reached,
    )

    assert.isTrue(Exit.hasInterrupts(exit))
    assert.deepStrictEqual(yield* Ref.get(r.database), ["settled_at"])
    assert.deepStrictEqual(yield* Ref.get(r.memory), ["settledByHand"])
  }),
)

it.effect(
  "interrupting a Settle stuck stopping its Turn ends it, keeps the record, frees the lock",
  () =>
    Effect.gen(function* () {
      const r = yield* records
      const lock = newLock()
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
    const lock = newLock()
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
      newLock().step("thread-1", {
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
      newLock().step("thread-1", {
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
    const lock = newLock()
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
  const lock = newLock()
  const guardedWrite: Effect.Effect<void, never, Held<"ThreadWrite">> = Effect.void

  // @ts-expect-error Held<"ThreadWrite"> stays in R outside a step
  const unguarded: Effect.Effect<void> = lock.exclusive("thread-1", guardedWrite)

  assert.isDefined(unguarded)
})

it("a second lock with the same name is rejected", () => {
  const name = `Twice${(locksMade += 1)}`

  WriteLock.keyed(name)

  assert.throws(() => WriteLock.keyed(name), `WriteLock "${name}" is already registered`)
})

it.effect("a step on the key its own fiber holds dies instead of waiting on itself", () =>
  Effect.gen(function* () {
    const lock = newLock()

    const exit = yield* Effect.exit(
      lock.step("thread-1", {
        check: Effect.void,
        save: () => Effect.void,
        apply: () =>
          lock
            .step("thread-1", {
              check: Effect.void,
              save: () => Effect.void,
              apply: () => Effect.void,
            })
            .pipe(Effect.orDie),
      }),
    )

    assert.isTrue(Exit.hasDies(exit))
    assert.deepStrictEqual(yield* lock.activeKeys, [])

    yield* lock.step("thread-1", {
      check: Effect.void,
      save: () => Effect.void,
      apply: () => Effect.void,
    })
  }),
)

it.effect("a step on another fiber's key still waits for it", () =>
  Effect.gen(function* () {
    const lock = newLock()
    const log: Array<string> = []
    const holding = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const holder = yield* Effect.forkChild(
      lock.step("thread-1", {
        check: Deferred.succeed(holding, undefined).pipe(Effect.andThen(Deferred.await(release))),
        save: () => Effect.sync(() => log.push("holder")),
        apply: () => Effect.void,
      }),
    )

    yield* Deferred.await(holding)

    const waiter = yield* Effect.forkChild(
      lock.step("thread-1", {
        check: Effect.void,
        save: () => Effect.sync(() => log.push("waiter")),
        apply: () => Effect.void,
      }),
      { startImmediately: true },
    )

    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(holder)
    yield* Fiber.join(waiter)

    assert.deepStrictEqual(log, ["holder", "waiter"])
  }),
)

it.effect("after runs under the lock: a waiting step does not start until after finishes", () =>
  Effect.gen(function* () {
    const lock = newLock()
    const log: Array<string> = []
    const inAfter = yield* Deferred.make<void>()
    const finishAfter = yield* Deferred.make<void>()

    const first = yield* Effect.forkChild(
      lock.step("thread-1", {
        check: Effect.void,
        save: () => Effect.void,
        apply: () => Effect.void,
        after: () =>
          Deferred.succeed(inAfter, undefined).pipe(
            Effect.andThen(Deferred.await(finishAfter)),
            Effect.andThen(Effect.sync(() => log.push("after done"))),
          ),
      }),
    )

    yield* Deferred.await(inAfter)

    const second = yield* Effect.forkChild(
      lock.step("thread-1", {
        check: Effect.sync(() => log.push("second check")),
        save: () => Effect.void,
        apply: () => Effect.void,
      }),
      { startImmediately: true },
    )

    assert.deepStrictEqual(log, [])

    yield* Deferred.succeed(finishAfter, undefined)
    yield* Fiber.join(first)
    yield* Fiber.join(second)

    assert.deepStrictEqual(log, ["after done", "second check"])
  }),
)

it.effect("an error from after surfaces and the commit stays", () =>
  Effect.gen(function* () {
    const r = yield* records
    const lock = newLock()

    const exit = yield* Effect.exit(
      lock.step("thread-1", {
        check: Effect.void,
        save: () => add(r.database, "saved"),
        apply: () => add(r.memory, "applied"),
        after: () => Effect.fail("stop failed"),
      }),
    )

    assert.deepStrictEqual(exit, Exit.fail("stop failed"))
    assert.deepStrictEqual(yield* Ref.get(r.database), ["saved"])
    assert.deepStrictEqual(yield* Ref.get(r.memory), ["applied"])
    assert.deepStrictEqual(yield* lock.activeKeys, [])
  }),
)

it.effect("a defect in apply leaves save stored and the mirror unapplied", () =>
  Effect.gen(function* () {
    const r = yield* records
    const lock = newLock()

    const exit = yield* Effect.exit(
      lock.step("thread-1", {
        check: Effect.void,
        save: () => add(r.database, "saved"),
        apply: () => Effect.die("apply broke"),
      }),
    )

    assert.isTrue(Exit.hasDies(exit))
    assert.deepStrictEqual(yield* Ref.get(r.database), ["saved"])
    assert.deepStrictEqual(yield* Ref.get(r.memory), [])
    assert.deepStrictEqual(yield* lock.activeKeys, [])
  }),
)

const holding = (log: Array<string>, name: string, release: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    log.push(`${name} start`)
    yield* Deferred.await(release)
    log.push(`${name} end`)
  })

it.effect("exclusive: runs one holder per key at a time and forgets the key once released", () =>
  Effect.gen(function* () {
    const lock = newLock()
    const log: Array<string> = []
    const releaseFirst = yield* Deferred.make<void>()
    const releaseSecond = yield* Deferred.make<void>()

    const first = yield* Effect.forkChild(
      lock.exclusive("a", holding(log, "first", releaseFirst)),
      {
        startImmediately: true,
      },
    )

    const second = yield* Effect.forkChild(
      lock.exclusive("a", holding(log, "second", releaseSecond)),
      { startImmediately: true },
    )

    assert.deepStrictEqual(log, ["first start"])
    assert.deepStrictEqual(yield* lock.activeKeys, ["a"])

    yield* Deferred.succeed(releaseFirst, undefined)
    yield* Fiber.join(first)
    assert.deepStrictEqual(yield* lock.activeKeys, ["a"])
    yield* Deferred.succeed(releaseSecond, undefined)
    yield* Fiber.join(second)

    assert.deepStrictEqual(log, ["first start", "first end", "second start", "second end"])
    assert.deepStrictEqual(yield* lock.activeKeys, [])
  }),
)

it.effect("exclusive: runs different keys concurrently", () =>
  Effect.gen(function* () {
    const lock = newLock()
    const release = yield* Deferred.make<void>()
    const entered = yield* Deferred.make<void>()

    const holder = yield* Effect.forkChild(
      lock.exclusive(
        "a",
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      ),
    )

    yield* Deferred.await(entered)
    yield* lock.exclusive("b", Effect.void)

    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(holder)
    assert.deepStrictEqual(yield* lock.activeKeys, [])
  }),
)

it.effect("exclusive: forgets the key when the holder and a waiter are interrupted", () =>
  Effect.gen(function* () {
    const lock = newLock()
    const entered = yield* Deferred.make<void>()

    const holder = yield* Effect.forkChild(
      lock.exclusive("a", Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))),
    )

    yield* Deferred.await(entered)

    const waiter = yield* Effect.forkChild(lock.exclusive("a", Effect.void), {
      startImmediately: true,
    })

    yield* Fiber.interrupt(waiter)
    assert.deepStrictEqual(yield* lock.activeKeys, ["a"])

    yield* Fiber.interrupt(holder)
    assert.deepStrictEqual(yield* lock.activeKeys, [])
  }),
)
