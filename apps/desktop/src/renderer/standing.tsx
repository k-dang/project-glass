import {
  type InboxThread,
  type RequestPart,
  StandingIdle,
  type ThreadPullRequest,
  type ThreadStanding,
} from "@glass/contracts"
import { cn } from "cn"
import { Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { CircleCheck, CircleDashed, CircleHelp, GitPullRequest } from "lucide-react"
import { mergedLabel, type StatusLabel, turnEndingLooks } from "./status"
import { threadPullRequestsAtom, threadStandingsAtom } from "./threadsArea"

export const waitingLook: StatusLabel = {
  label: "Waiting on you",
  icon: CircleHelp,
  tone: "text-modified",
}

export const workingLook: StatusLabel = { label: "Working", icon: CircleDashed, tone: "text-info" }

export const finishedLook: StatusLabel = {
  label: "Finished",
  icon: CircleCheck,
  tone: "text-muted-foreground",
}

const mergedLook: StatusLabel = { ...mergedLabel, label: "Merged" }

const pullRequestOpenLook: StatusLabel = {
  label: "PR open",
  icon: GitPullRequest,
  tone: "text-added",
}

const pullRequestLook = (state: ThreadPullRequest["state"] | undefined) =>
  Match.value(state).pipe(
    Match.when(Predicate.isTagged("Merged"), () => mergedLook),
    Match.when(Predicate.isTagged("Open"), () => pullRequestOpenLook),
    Match.orElse(() => finishedLook),
  )

const noStandings: ReadonlyMap<string, ThreadStanding> = new Map()

const idle = StandingIdle.make({ ended: null, unseen: false })

export const noPullRequests: ReadonlyMap<string, ThreadPullRequest> = new Map()

export const waitingRequests = (waiting: InboxThread | undefined): ReadonlyArray<RequestPart> =>
  waiting?.reasons.flatMap((reason) =>
    Predicate.isTagged(reason, "WaitingRequests") ? reason.requests : [],
  ) ?? []

export const isWaitingOnYou = Predicate.isTagged("Waiting")

export const isBusy = (standing: ThreadStanding) =>
  Predicate.isTagged(standing, "Working") || Predicate.isTagged(standing, "Backgrounded")

const endedOf = (standing: ThreadStanding) => ("ended" in standing ? standing.ended : null)

const unseenEndOf = (standing: ThreadStanding) =>
  "unseen" in standing && standing.unseen ? standing.ended : null

export const markerOf = (standing: ThreadStanding): StatusLabel | null => {
  if (isWaitingOnYou(standing)) return waitingLook

  const unseen = unseenEndOf(standing)

  if (unseen !== null) return turnEndingLooks[unseen.ending._tag]

  return isBusy(standing) ? workingLook : null
}

export const lookOf = (
  standing: ThreadStanding,
  pullRequest: ThreadPullRequest["state"] | undefined,
): StatusLabel => {
  const marker = markerOf(standing)

  if (marker !== null && marker !== turnEndingLooks.Done) return marker

  if (isBusy(standing)) return workingLook

  const ended = endedOf(standing)

  return ended === null || Predicate.isTagged(ended.ending, "Done")
    ? pullRequestLook(pullRequest)
    : turnEndingLooks[ended.ending._tag]
}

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

export const standingLooksAtom = Atom.make((get) => {
  const standingOf = get(standingsAtom)

  const pullRequests = Option.getOrElse(
    AsyncResult.value(get(threadPullRequestsAtom)),
    () => noPullRequests,
  )

  return (threadId: string) => lookOf(standingOf(threadId), pullRequests.get(threadId)?.state)
})

export function StandingIcon(props: { look: StatusLabel; className?: string }) {
  const { icon: Icon, tone } = props.look

  return (
    <Icon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0",
        tone,
        props.look === workingLook &&
          "animate-spin [animation-duration:2.5s] motion-reduce:animate-none",
        props.className,
      )}
    />
  )
}
