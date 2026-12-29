import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { type PullRequestRef, referenceKey } from "@glass/contracts"
import { Equal, HashSet, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useEffect } from "react"
import { threadPullRequestsAtom } from "./threadsArea"

const seenMergedAtom = Atom.make(HashSet.empty<string>()).pipe(Atom.keepAlive)

const mergedAtom = Atom.make((get) => {
  const listed = Option.getOrUndefined(AsyncResult.value(get(threadPullRequestsAtom)))

  const merged = Array.from(listed?.values() ?? [])
    .flat()
    .filter(({ state }) => Predicate.isTagged(state, "Merged"))
    .map(({ ref }) => referenceKey(ref))

  return HashSet.union(get(seenMergedAtom), HashSet.fromIterable(merged))
}).pipe(Atom.withEquality(Equal.asEquivalence()))

export const useIsMerged = () => {
  const merged = useAtomValue(mergedAtom)

  return (ref: PullRequestRef) => HashSet.has(merged, referenceKey(ref))
}

export const useNoteMerged = (ref: PullRequestRef, merged: boolean) => {
  const setSeen = useAtomSet(seenMergedAtom)
  const key = referenceKey(ref)

  useEffect(() => {
    if (merged) setSeen(HashSet.add(key))
  }, [merged, key, setSeen])
}
