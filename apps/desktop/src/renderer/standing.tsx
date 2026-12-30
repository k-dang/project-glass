import {
  decisionSummary,
  type LeadThreadReason,
  type RequestPart,
  StandingIdle,
  type ThreadPullRequest,
  type ThreadStanding,
} from "@glass/contracts"
import { cn } from "cn"
import { Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { CircleAlert, CircleCheck, CircleDashed, CircleHelp, GitPullRequest } from "lucide-react"
import { mergedLabel, type StatusLabel, turnEndingLooks } from "./status"
import { pullRequestsOfThreadAtom, threadStandingsAtom } from "./threadsArea"

export const waitingLook: StatusLabel = {
  label: "Waiting on you",
  icon: CircleHelp,
  tone: "text-modified",
}

export const workingLook: StatusLabel = { label: "Working", icon: CircleDashed, tone: "text-info" }

export const stalledLook: StatusLabel = {
  label: "Stalled",
  icon: CircleAlert,
  tone: "text-deleted",
}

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

export const pullRequestsLook = (pullRequests: ReadonlyArray<ThreadPullRequest>) => {
  const some = (tag: ThreadPullRequest["state"]["_tag"]) =>
    pullRequests.some(({ state }) => Predicate.isTagged(state, tag))

  if (some("Open")) return pullRequestOpenLook

  return some("Merged") ? mergedLook : finishedLook
}

const noStandings: ReadonlyMap<string, ThreadStanding> = new Map()

const idle = StandingIdle.make({ ended: null, unseen: false })

export const requestNames: Record<RequestPart["_tag"], string> = {
  PermissionRequest: "Permission request",
  Question: "Question",
}

export const leadThreadLook = (reason: LeadThreadReason): StatusLabel =>
  Match.valueTags(reason, {
    NeedsYou: ({ decision }) => ({ ...waitingLook, label: decisionSummary(decision) }),
    Stalled: () => stalledLook,
  })

const isWaitingOnYou = Predicate.isTagged("Waiting")

export const isBusy = (standing: ThreadStanding) =>
  Predicate.isTagged(standing, "Working") || Predicate.isTagged(standing, "Backgrounded")

const endedOf = (standing: ThreadStanding) => ("ended" in standing ? standing.ended : null)

const unseenEndOf = (standing: ThreadStanding) =>
  "unseen" in standing && standing.unseen ? standing.ended : null

export const canMarkUnread = (standing: ThreadStanding) =>
  !isBusy(standing) && endedOf(standing) !== null && unseenEndOf(standing) === null

export const markerOf = (standing: ThreadStanding): StatusLabel | null => {
  if (isWaitingOnYou(standing)) return waitingLook

  const unseen = unseenEndOf(standing)

  if (isBusy(standing) && (unseen === null || Predicate.isTagged(unseen.ending, "Done")))
    return workingLook

  return unseen === null ? null : turnEndingLooks[unseen.ending._tag]
}

const urgencies: ReadonlyMap<StatusLabel, number> = new Map([
  [waitingLook, 0],
  [workingLook, 2],
  [turnEndingLooks.Done, 3],
])

const urgencyOf = (look: StatusLabel) => urgencies.get(look) ?? 1

export const mostUrgent = (looks: ReadonlyArray<StatusLabel | null>): StatusLabel | null =>
  looks
    .filter((look) => look !== null)
    .toSorted((one, other) => urgencyOf(one) - urgencyOf(other))[0] ?? null

export const activeLookOf = (standing: ThreadStanding): StatusLabel | null => {
  const ended = endedOf(standing)
  const look = markerOf(standing) ?? (ended && turnEndingLooks[ended.ending._tag])

  return look === turnEndingLooks.Done ? null : look
}

export const lookOf = (
  standing: ThreadStanding,
  pullRequests: ReadonlyArray<ThreadPullRequest>,
): StatusLabel => activeLookOf(standing) ?? pullRequestsLook(pullRequests)

const standingMapAtom = Atom.make((get) =>
  Option.getOrElse(AsyncResult.value(get(threadStandingsAtom)), () => noStandings),
)

export const standingsAtom = Atom.make((get) => {
  const standings = get(standingMapAtom)

  return (threadId: string): ThreadStanding => standings.get(threadId) ?? idle
})

const sameIds = (one: ReadonlySet<string>, other: ReadonlySet<string>) =>
  one.size === other.size && Array.from(one).every((id) => other.has(id))

const threadIdsWhere = (matches: (standing: ThreadStanding) => boolean) =>
  Atom.make(
    (get): ReadonlySet<string> =>
      new Set(
        Array.from(get(standingMapAtom)).flatMap(([threadId, standing]) =>
          matches(standing) ? [threadId] : [],
        ),
      ),
  ).pipe(Atom.withEquality(sameIds))

export const threadsWithStandingAtom = threadIdsWhere(() => true)

export const settledThreadsAtom = threadIdsWhere(Predicate.isTagged("Settled"))

export const busyThreadsAtom = threadIdsWhere(isBusy)

export const workingThreadsAtom = threadIdsWhere((standing) => markerOf(standing) === workingLook)

export const standingLooksAtom = Atom.make((get) => {
  const standingOf = get(standingsAtom)
  const pullRequestsOf = get(pullRequestsOfThreadAtom)

  return (threadId: string) => lookOf(standingOf(threadId), pullRequestsOf(threadId))
})

export function StandingIcon(props: { look: StatusLabel; className?: string }) {
  const { icon: Icon, tone } = props.look

  return <Icon aria-hidden className={cn("size-3.5 shrink-0", tone, props.className)} />
}
