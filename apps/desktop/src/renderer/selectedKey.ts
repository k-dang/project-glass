import { Option } from "effect"
import { Atom } from "effect/reactivity"

interface Selection {
  readonly keys: ReadonlyArray<string>
  readonly key: string | null
}

const nextRemaining = (
  previous: ReadonlyArray<string>,
  current: string,
  next: ReadonlyArray<string>,
) => {
  const at = Math.max(previous.indexOf(current), 0)
  const nearest = [current, ...previous.slice(at), ...previous.slice(0, at).toReversed()]

  return nearest.find((key) => next.includes(key)) ?? next[0] ?? current
}

export const selectedKeyAtom = (keysAtom: Atom.Atom<ReadonlyArray<string>>) => {
  const selectionAtom = Atom.writable(
    (get): Selection => {
      const keys = get(keysAtom)
      const before = Option.getOrNull(get.self<Selection>())

      if (before === null || before.key === null) return { keys, key: keys[0] ?? null }

      return { keys, key: nextRemaining(before.keys, before.key, keys) }
    },
    (ctx, key: string) => ctx.setSelf({ keys: ctx.get(keysAtom), key }),
  )

  return Atom.map(selectionAtom, ({ keys, key }) => (keys.length === 0 ? null : key)).pipe(
    Atom.keepAlive,
  )
}
