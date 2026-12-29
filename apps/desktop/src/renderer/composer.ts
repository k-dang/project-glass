import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react"
import { nothingUnsent, type SentMessage } from "@glass/contracts"
import { Effect, Exit, Option } from "effect"
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity"
import { useContext, useEffect, useRef } from "react"
import { Backend, type BackendError, backendRuntime, backendRuntimeOf } from "./backend"

const SAVE_DELAY_MS = 400

export interface PersistedComposer {
  readonly composerKey: string
  readonly unsent: Atom.Atom<AsyncResult.AsyncResult<SentMessage, BackendError>>
  readonly saveUnsent: (registry: AtomRegistry.AtomRegistry, composed: SentMessage) => void
}

interface MountedComposer {
  readonly element: HTMLElement
  readonly insert: (link: string) => void
  readonly send: () => void
  readonly focus: () => void
}

export const mountedComposersAtom = Atom.family((_key: string) =>
  Atom.make<ReadonlyArray<MountedComposer>>([]).pipe(Atom.keepAlive),
)

export const writtenAtom = Atom.family((_key: string) =>
  Atom.make<SentMessage | null>(null).pipe(Atom.keepAlive),
)

export const newThreadComposer: PersistedComposer = {
  composerKey: "new",
  unsent: backendRuntime.atom(Backend.use((backend) => backend.GetNewThreadUnsentMessage())),
  saveUnsent: (registry, composed) =>
    void backendRuntimeOf(registry).runPromiseExit(
      Backend.use((backend) => backend.SaveNewThreadUnsentMessage(composed)),
    ),
}

export const updateComposed = async (
  registry: AtomRegistry.AtomRegistry,
  composer: PersistedComposer,
  update: (current: SentMessage) => SentMessage,
) => {
  const kept = await Effect.runPromiseExit(AtomRegistry.getResult(registry, composer.unsent))

  registry.update(writtenAtom(composer.composerKey), (written) =>
    update(written ?? (Exit.isSuccess(kept) ? kept.value : nothingUnsent)),
  )
}

export const withAdded = (message: string, text: string, separator = " ") => {
  const before = message.trimEnd()

  return before === "" ? `${text} ` : `${before}${separator}${text} `
}

export const addToUnsent = async (
  registry: AtomRegistry.AtomRegistry,
  composer: PersistedComposer,
  text: string,
  separator?: string,
) => {
  await updateComposed(registry, composer, (current) => ({
    ...current,
    message: withAdded(current.message, text, separator),
  }))

  registry.get(mountedComposersAtom(composer.composerKey)).at(-1)?.focus()
}

export function usePersistedComposer(composer: PersistedComposer) {
  const registry = useContext(RegistryContext)
  const [written, setWritten] = useAtom(writtenAtom(composer.composerKey))

  const kept = Option.getOrElse(
    AsyncResult.value(useAtomValue(composer.unsent)),
    () => nothingUnsent,
  )

  const unsaved = useRef<SentMessage | null>(null)

  useEffect(() => {
    if (written === null) return undefined

    unsaved.current = written

    const timer = setTimeout(() => {
      unsaved.current = null
      composer.saveUnsent(registry, written)
    }, SAVE_DELAY_MS)

    return () => clearTimeout(timer)
  }, [registry, composer, written])

  useEffect(
    () => () => {
      if (unsaved.current !== null) composer.saveUnsent(registry, unsaved.current)
    },
    [registry, composer],
  )

  const setComposed = (update: (current: SentMessage) => SentMessage) =>
    setWritten((current) => update(current ?? kept))

  return [written ?? kept, setComposed] as const
}
