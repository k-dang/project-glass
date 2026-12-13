import {
  type InboxThread,
  type RequestPart,
  StandingIdle,
  type ThreadPullRequest,
  type ThreadStanding,
  type TurnEnd,
  type TurnEnding,
} from "@glass/contracts"
import { cn } from "cn"
import { Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { CircleCheck, CircleDashed, CircleHelp, GitPullRequest } from "lucide-react"
import { mergedLabel, type StatusLabel, turnEndingLooks } from "./status"
import { threadPullRequestsAtom, threadStandingsAtom } from "./threadsArea"

export type StandingLook =
  | "waiting"
  | "working"
  | "failed"
  | "cutOff"
  | "interrupted"
  | "merged"
  | "pullRequest"
  | "finished"

export const standingLooks: Record<StandingLook, StatusLabel> = {
  waiting: { label: "Waiting on you", icon: CircleHelp, tone: "text-modified" },
  working: { label: "Working", icon: CircleDashed, tone: "text-info" },
  failed: turnEndingLooks.Failed,
  cutOff: turnEndingLooks.CutOff,
  interrupted: turnEndingLooks.Interrupted,
  merged: { ...mergedLabel, label: "Merged" },
  pullRequest: { label: "PR open", icon: GitPullRequest, tone: "text-added" },
  finished: { label: "Finished", icon: CircleCheck, tone: "text-muted-foreground" },
}

const noStandings: ReadonlyMap<string, ThreadStanding> = new Map()

const idle = StandingIdle.make({ unseen: null })

export const noPullRequests: ReadonlyMap<string, ThreadPullRequest> = new Map()

export const waitingRequests = (waiting: InboxThread | undefined): ReadonlyArray<RequestPart> =>
  waiting?.reasons.flatMap((reason) =>
    Predicate.isTagged(reason, "WaitingRequests") ? reason.requests : [],
  ) ?? []

export const isWaiting = Predicate.isTagged("Waiting")

export const isWorking = (standing: ThreadStanding) =>
  Predicate.isTagged(standing, "Working") || Predicate.isTagged(standing, "Backgrounded")

export const unseenOf = (standing: ThreadStanding): TurnEnd | null =>
  "unseen" in standing ? standing.unseen : null

const standingMapAtom = Atom.make((get) =>
  Option.getOrElse(AsyncResult.value(get(threadStandingsAtom)), () => noStandings),
)

export const standingsAtom = Atom.make((get) => {
  const standings = get(standingMapAtom)

  return (threadId: string): ThreadStanding => standings.get(threadId) ?? idle
})

const sameIds = (one: ReadonlySet<string>, other: ReadonlySet<string>) =>
  one.size === other.size && Array.from(one).every((id) => other.has(id))

export const settledThreadsAtom = Atom.make(
  (get): ReadonlySet<string> =>
    new Set(
      Array.from(get(standingMapAtom)).flatMap(([threadId, standing]) =>
        Predicate.isTagged(standing, "Settled") ? [threadId] : [],
      ),
    ),
).pipe(Atom.withEquality(sameIds))

const troubledLooks: Partial<Record<TurnEnding["_tag"], StandingLook>> = {
  Failed: "failed",
  CutOff: "cutOff",
  Interrupted: "interrupted",
}

export const standingLooksAtom = Atom.make((get) => {
  const standingOf = get(standingsAtom)

  const pullRequests = Option.getOrElse(
    AsyncResult.value(get(threadPullRequestsAtom)),
    () => noPullRequests,
  )

  return (threadId: string): StandingLook => {
    const standing = standingOf(threadId)

    if (isWaiting(standing)) return "waiting"

    if (isWorking(standing)) return "working"

    const unseen = unseenOf(standing)
    const troubled = unseen === null ? undefined : troubledLooks[unseen.ending._tag]

    if (troubled !== undefined) return troubled

    return Match.value(pullRequests.get(threadId)?.state).pipe(
      Match.when(Predicate.isTagged("Merged"), () => "merged" as const),
      Match.when(Predicate.isTagged("Open"), () => "pullRequest" as const),
      Match.orElse(() => "finished" as const),
    )
  }
})

export function StandingIcon(props: { standing: StandingLook; className?: string }) {
  const { icon: Icon, tone } = standingLooks[props.standing]

  return (
    <Icon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0",
        tone,
        props.standing === "working" &&
          "animate-spin [animation-duration:2.5s] motion-reduce:animate-none",
        props.className,
      )}
    />
  )
}
