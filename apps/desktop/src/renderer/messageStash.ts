import type { SentMessage } from "@glass/contracts"
import { DateTime } from "effect"
import { Atom, type AtomRegistry } from "effect/reactivity"

export type StashedMessage = {
  readonly id: string
  readonly stashedAt: DateTime.Utc
  readonly content: SentMessage
}

export const stashAtom = Atom.make<ReadonlyArray<StashedMessage>>([]).pipe(Atom.keepAlive)

export const stashMessage = (registry: AtomRegistry.AtomRegistry, content: SentMessage) =>
  registry.update(stashAtom, (stash) => [
    { id: crypto.randomUUID(), stashedAt: DateTime.nowUnsafe(), content },
    ...stash,
  ])

export const dropStashed = (registry: AtomRegistry.AtomRegistry, id: string) =>
  registry.update(stashAtom, (stash) => stash.filter((stashed) => stashed.id !== id))
