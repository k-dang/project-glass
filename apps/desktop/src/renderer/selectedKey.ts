import { Option } from "effect"
import { Atom } from "effect/reactivity"

interface Selection {
  readonly keys: ReadonlyArray<string>
  readonly key: string | null
}

const nextRemaining = (
  previous: readonly string[],
  current: string | null,
  next: readonly string[],
): string | null => {
  if (next.length === 0) return null

  if (current !== null && next.includes(current)) return current

  if (current === null) return next[0] ?? null

  const at = previous.indexOf(current)
  const later = at === -1 ? undefined : previous.slice(at + 1).find((key) => next.includes(key))

  if (later !== undefined) return later

  const earlier = previous
    .slice(0, Math.max(at, 0))
    .toReversed()
    .find((key) => next.includes(key))

  return earlier ?? next[0] ?? null
}

export const selectedKeyAtom = (keysAtom: Atom.Atom<ReadonlyArray<string>>) => {
  const selectionAtom = Atom.writable(
    (get): Selection => {
      const keys = get(keysAtom)
      const before = Option.getOrNull(get.self<Selection>())
      const key = before?.key ?? null

      return { keys, key: nextRemaining(before?.keys ?? keys, key, keys) ?? key }
    },
    (ctx, key: string) => ctx.setSelf({ keys: ctx.get(keysAtom), key }),
  ).pipe(Atom.keepAlive)

  return Atom.writable(
    (get) => {
      const { keys, key } = get(selectionAtom)

      return keys.length === 0 ? null : key
    },
    (ctx, key: string) => ctx.set(selectionAtom, key),
  )
}
