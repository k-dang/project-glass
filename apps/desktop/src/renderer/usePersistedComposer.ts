import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react"
import { nothingUnsent, type SentMessage } from "@glass/contracts"
import { Option } from "effect"
import { Atom, AsyncResult, type AtomRegistry } from "effect/reactivity"
import { useContext, useEffect, useRef } from "react"
import type { BackendError } from "./backend"

const SAVE_DELAY_MS = 400

export const writtenAtom = Atom.family((_key: string) =>
  Atom.make<SentMessage | null>(null).pipe(Atom.keepAlive),
)

export interface PersistedComposer {
  readonly composerKey: string
  readonly unsent: Atom.Atom<AsyncResult.AsyncResult<SentMessage, BackendError>>
  readonly saveUnsent: (registry: AtomRegistry.AtomRegistry, composed: SentMessage) => void
}

export function usePersistedComposer(composer: PersistedComposer) {
  const registry = useContext(RegistryContext)
  const [written, setWritten] = useAtom(writtenAtom(composer.composerKey))
  const kept = Option.getOrNull(AsyncResult.value(useAtomValue(composer.unsent)))
  const composed = written ?? kept ?? nothingUnsent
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
    setWritten((current) => update(current ?? kept ?? nothingUnsent))

  return [composed, setComposed] as const
}
