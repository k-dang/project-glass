import { useAtom } from "@effect/atom-react"
import { Equivalence } from "effect"
import type { Atom } from "effect/reactivity"
import { useLayoutEffect, useState } from "react"

const sameOrder = Equivalence.Array(Equivalence.String)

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

export function useSelectedKey(
  pickedAtom: Atom.Writable<string | null>,
  keys: ReadonlyArray<string>,
) {
  const [picked, setPicked] = useAtom(pickedAtom)
  const [previous, setPrevious] = useState(keys)
  const selected = nextRemaining(previous, picked, keys)
  const settled = selected === null || selected === picked

  if (settled && !sameOrder(previous, keys)) setPrevious(keys)

  useLayoutEffect(() => {
    if (!settled) setPicked(selected)
  }, [settled, selected, setPicked])

  return [selected, setPicked] as const
}
