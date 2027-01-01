import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type PullRequestRef,
  type PullRequestState,
  referenceKey,
  type ThreadPullRequest,
  type ThreadPullRequestState,
} from "@glass/contracts"
import { HashMap, Match, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useEffect } from "react"
import { finishedStates } from "./status"
import { threadPullRequestsAtom } from "./threadsArea"

type States = HashMap.HashMap<string, PullRequestState>

const noStates: States = HashMap.empty()

const listedState = (state: ThreadPullRequestState) =>
  Match.valueTags(state, {
    Open: (): PullRequestState => "open",
    Merged: (): PullRequestState => "merged",
    Closed: (): PullRequestState => "closed",
  })

const seenAtom = Atom.make(noStates).pipe(Atom.keepAlive)

const note = (states: States, key: string, state: PullRequestState) =>
  HashMap.modifyAt(states, key, (known) =>
    Option.contains(known, "merged") ? known : Option.some(state),
  )

const listedStates = (pullRequests: ReadonlyArray<ThreadPullRequest>) =>
  pullRequests.reduce(
    (states, { ref, state }) => note(states, referenceKey(ref), listedState(state)),
    noStates,
  )

const withChanges = (latest: States, before: States, now: States) =>
  HashMap.reduce(now, latest, (states, state, key) =>
    Option.contains(HashMap.get(before, key), state) ? states : note(states, key, state),
  )

interface Known {
  readonly listed: States
  readonly seen: States
  readonly latest: States
}

const knownAtom = Atom.make((get): Known => {
  const before = Option.getOrElse(get.self<Known>(), (): Known => ({
    listed: noStates,
    seen: noStates,
    latest: noStates,
  }))

  const rows = Option.getOrUndefined(AsyncResult.value(get(threadPullRequestsAtom)))
  const listed = listedStates(Array.from(rows?.values() ?? []).flat())
  const seen = get(seenAtom)

  return {
    listed,
    seen,
    latest: withChanges(withChanges(before.latest, before.listed, listed), before.seen, seen),
  }
}).pipe(Atom.keepAlive)

export const useFinishedState = () => {
  const latest = useAtomValue(knownAtom, (known) => known.latest)

  return (ref: PullRequestRef) =>
    finishedStates[Option.getOrElse(HashMap.get(latest, referenceKey(ref)), () => "open" as const)]
}

export const useNoteState = (ref: PullRequestRef, state: PullRequestState | undefined) => {
  const setSeen = useAtomSet(seenAtom)
  const key = referenceKey(ref)

  useEffect(() => {
    if (state !== undefined) setSeen(HashMap.set(key, state))
  }, [state, key, setSeen])
}
