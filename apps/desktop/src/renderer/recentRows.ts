import { type PullRequestRef, referenceKey } from "@glass/contracts"
import { Atom } from "effect/reactivity"

const RECENT_LIMIT = 5

export const recentAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive)

export const pullRequestRowId = (ref: PullRequestRef) => `pr:${referenceKey(ref)}`

export const withRecent =
  (id: string) =>
  (ids: ReadonlyArray<string>): ReadonlyArray<string> =>
    [id, ...ids.filter((each) => each !== id)].slice(0, RECENT_LIMIT)
