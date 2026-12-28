import { Effect, Equal, Exit, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type Backend, type BackendError, backendRuntime } from "./backend"
import { noteSaved, readAgain, savedSetting } from "./savedSetting"

export function autosaveSetting<A>(
  read: Effect.Effect<A, BackendError, Backend>,
  write: (value: A) => Effect.Effect<A, BackendError, Backend>,
  normalize: (value: A) => A,
) {
  const saved = Atom.writable(savedSetting(read).read, (ctx, value: A) =>
    ctx.setSelf(AsyncResult.success(value)),
  ).pipe(Atom.keepAlive)

  const draft = Atom.make<A | null>(null).pipe(Atom.keepAlive)
  const pending = Atom.make<A | null>(null).pipe(Atom.keepAlive)

  const save = backendRuntime
    .fn((_: void, get) =>
      Effect.gen(function* () {
        for (let next = get(pending); next !== null; next = get(pending)) {
          get.set(pending, null)
          const result = yield* Effect.exit(write(next))

          if (Exit.isFailure(result)) {
            if (get(pending) !== null) continue

            return yield* Effect.failCause(result.cause)
          }

          yield* noteSaved(get)
          const shown = yield* readAgain(get, saved)

          if (Exit.isFailure(shown)) get.set(saved, result.value)

          if (Equal.equals(get(draft), next)) get.set(draft, null)
        }

        return undefined
      }),
    )
    .pipe(Atom.keepAlive)

  const commit = Atom.writable(
    () => undefined,
    (ctx, value: A) => {
      const next = normalize(value)
      const waiting = ctx.get(save).waiting
      ctx.set(draft, next)

      if (!waiting) {
        const current = AsyncResult.value(ctx.get(saved))

        if (Option.exists(current, (stored) => Equal.equals(stored, next))) {
          ctx.set(draft, null)

          return
        }
      }

      ctx.set(pending, next)

      if (!waiting) ctx.set(save, undefined)
    },
  )

  return { draft, save, saved, commit, normalize }
}
