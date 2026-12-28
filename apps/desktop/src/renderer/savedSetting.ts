import { Effect, Stream } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type Backend, type BackendError, backendRuntime, watchBackend } from "./backend"

const changesAtom = watchBackend((backend) =>
  backend.WatchSettingsChanges().pipe(Stream.map(() => Symbol("settings changed"))),
)

const lastChangeAtom = Atom.make((get) => {
  const changes = get(changesAtom)

  return AsyncResult.isInitial(changes) ? null : AsyncResult.value(changes)
})

export const savedSetting = <A>(read: Effect.Effect<A, BackendError, Backend>) =>
  backendRuntime.atom((get) => (get(lastChangeAtom) === null ? Effect.never : read))

export const readAgain = <A>(
  get: Atom.FnContext,
  setting: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
) =>
  Effect.suspend(() => {
    get.refresh(setting)

    return Effect.exit(get.result(setting, { suspendOnWaiting: true }))
  })
