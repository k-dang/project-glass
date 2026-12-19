import { Context, Effect, Semaphore } from "effect"

export interface Held<Lock extends string> {
  readonly lock: Lock
}

export interface WriteStepPhases<
  Checked,
  Saved,
  Committed,
  E1,
  R1,
  E2,
  E3,
  R3,
  Lock extends string,
> {
  readonly check: Effect.Effect<Checked, E1, R1>
  readonly save: (checked: Checked) => Effect.Effect<Saved, E2, Held<Lock>>
  readonly apply: (checked: Checked, saved: Saved) => Effect.Effect<Committed, never, Held<Lock>>
  readonly after?: (committed: Committed) => Effect.Effect<void, E3, R3>
}

export interface WriteLock<Lock extends string> {
  readonly step: <Checked, Saved, Committed, E1, R1, E2, E3 = never, R3 = never>(
    key: string,
    phases: WriteStepPhases<Checked, Saved, Committed, E1, R1, E2, E3, R3, Lock>,
  ) => Effect.Effect<Committed, E1 | E2 | E3, R1 | R3>
  readonly exclusive: <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly held: Effect.Effect<void, never, Held<Lock>>
  readonly activeKeys: Effect.Effect<ReadonlyArray<string>>
  readonly waiting: (key: string) => Effect.Effect<number>
}

interface Entry {
  readonly semaphore: Semaphore.Semaphore
  users: number
}

const names = new Set<string>()

const keyed = <Lock extends string>(name: Lock): WriteLock<Lock> => {
  if (names.has(name)) throw new Error(`WriteLock "${name}" is already registered`)
  names.add(name)

  const grant = Context.Service<Held<Lock>, { readonly fiberId: number; active: boolean }>(
    `glass/Held/${name}`,
  )

  const held = Effect.flatMap(grant, (permission) =>
    Effect.withFiber((fiber) =>
      permission.active && permission.fiberId === fiber.id
        ? Effect.void
        : Effect.die(new Error(`WriteLock "${name}" is not held by this writer`)),
    ),
  )

  const entries = new Map<string, Entry>()
  const holders = new Map<string, number>()

  const enter = (key: string) =>
    Effect.sync(() => {
      const entry = entries.get(key) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 }

      entry.users += 1
      entries.set(key, entry)

      return entry
    })

  const leave = (key: string, entry: Entry) =>
    Effect.sync(() => {
      entry.users -= 1

      if (entry.users === 0) entries.delete(key)
    })

  const holding = <A, E, R>(key: string, body: Effect.Effect<A, E, R>) =>
    Effect.withFiber<A, E, R>((fiber) => {
      holders.set(key, fiber.id)

      return body.pipe(Effect.ensuring(Effect.sync(() => holders.delete(key))))
    })

  const locked = <A, E, R>(key: string, body: Effect.Effect<A, E, R>) =>
    Effect.withFiber<A, E, R>((fiber) =>
      holders.get(key) === fiber.id
        ? Effect.die(
            new Error(
              `WriteLock "${name}" is not re-entrant: key "${key}" is already held by this fiber`,
            ),
          )
        : Effect.acquireUseRelease(
            enter(key),
            ({ semaphore }) => semaphore.withPermits(1)(holding(key, body)),
            (entry) => leave(key, entry),
          ),
    )

  return {
    held,
    exclusive: locked,
    step: (key, { check, save, apply, after }) =>
      locked(
        key,
        Effect.gen(function* () {
          const checked = yield* check
          const permission = { fiberId: yield* Effect.fiberId, active: true }

          const committed = yield* Effect.uninterruptible(
            save(checked).pipe(
              Effect.flatMap((saved) => apply(checked, saved)),
              Effect.provideService(grant, permission),
              Effect.ensuring(
                Effect.sync(() => {
                  permission.active = false
                }),
              ),
            ),
          )

          if (after !== undefined) yield* after(committed)

          return committed
        }),
      ),
    activeKeys: Effect.sync(() => Array.from(entries.keys())),
    waiting: (key) =>
      Effect.sync(() => (entries.get(key)?.users ?? 0) - (holders.has(key) ? 1 : 0)),
  }
}

export interface SingleWriteLock<Lock extends string> {
  readonly held: WriteLock<Lock>["held"]
  readonly step: <Checked, Saved, Committed, E1, R1, E2, E3 = never, R3 = never>(
    phases: WriteStepPhases<Checked, Saved, Committed, E1, R1, E2, E3, R3, Lock>,
  ) => Effect.Effect<Committed, E1 | E2 | E3, R1 | R3>
}

const single = <Lock extends string>(name: Lock): SingleWriteLock<Lock> => {
  const lock = keyed(name)

  return { held: lock.held, step: (phases) => lock.step(name, phases) }
}

export const WriteLock = { keyed, single }
