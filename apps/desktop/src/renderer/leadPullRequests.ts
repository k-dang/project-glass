import {
  type Issue,
  type PullRequestOpen,
  type PullRequestRef,
  referenceKey,
  repositoryKey,
  type Thread,
  type ThreadPullRequestState,
} from "@glass/contracts"
import { Array as Arr, Match, Option, Order } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { CircleDashed, GitPullRequestDraft, TriangleAlert } from "lucide-react"
import { isBusy, standingsAtom, workingLook } from "./standing"
import { checksLabels, closedLabel, mergedLabel, type StatusLabel } from "./status"
import { isOpen } from "./ThreadPullRequest"
import { pullRequestsOfThreadAtom, threadPullRequestsAtom } from "./threadsArea"

export const readyLook: StatusLabel = { ...checksLabels.passing, label: "Ready to merge" }

export const openStatus = (
  { checks, isDraft, mergeConflict, changesRequested }: Omit<PullRequestOpen, "_tag">,
  threadIsWorking: boolean,
): StatusLabel => {
  if (mergeConflict === true)
    return { label: "Conflicts", icon: TriangleAlert, tone: "text-deleted" }

  if (checks === "failing") return { ...checksLabels.failing, label: "Checks failing" }

  if (changesRequested)
    return { label: "Changes requested", icon: TriangleAlert, tone: "text-modified" }

  if (isDraft) return { label: "Draft", icon: GitPullRequestDraft, tone: "text-muted-foreground" }

  if (threadIsWorking) return { ...workingLook, label: "Thread still working" }

  if (checks === "running") return { ...checksLabels.running, label: "Checks running" }

  if (checks === "unavailable") return { ...checksLabels.unavailable, label: "Checks unavailable" }

  if (mergeConflict === null)
    return { label: "Conflicts unknown", icon: CircleDashed, tone: "text-muted-foreground" }

  return readyLook
}

export interface LeadPullRequest {
  readonly ref: PullRequestRef
  readonly title: string
  readonly state: ThreadPullRequestState | null
  readonly status: StatusLabel | null
}

const rank = (pullRequest: LeadPullRequest) => {
  if (pullRequest.status === readyLook) return 0

  return isOpen(pullRequest) ? 1 : 2
}

export const inOrder: Order.Order<LeadPullRequest> = Order.combineAll([
  Order.mapInput(Order.Number, rank),
  Order.mapInput(Order.String, ({ ref }: LeadPullRequest) => repositoryKey(ref)),
  Order.mapInput(Order.flip(Order.Number), ({ ref }: LeadPullRequest) => ref.number),
])

const workedOnAtom = Atom.make((get): ReadonlySet<string> => {
  const standingOf = get(standingsAtom)
  const byThread = Option.getOrUndefined(AsyncResult.value(get(threadPullRequestsAtom)))

  return new Set(
    Array.from(byThread ?? []).flatMap(([threadId, pullRequests]) =>
      isBusy(standingOf(threadId)) ? pullRequests.map(({ ref }) => referenceKey(ref)) : [],
    ),
  )
})

export const leadPullRequestsAtom = Atom.make((get) => {
  const pullRequestsOf = get(pullRequestsOfThreadAtom)
  const workedOn = get(workedOnAtom)

  const statusOf = (ref: PullRequestRef, state: ThreadPullRequestState) =>
    Match.valueTags(state, {
      Open: (open) => openStatus(open, workedOn.has(referenceKey(ref))),
      Merged: () => mergedLabel,
      Closed: () => closedLabel,
    })

  return (
    issues: ReadonlyArray<Issue>,
    threads: ReadonlyArray<Thread>,
  ): ReadonlyArray<LeadPullRequest> => {
    const kept = issues.flatMap(({ pullRequests, title }) =>
      pullRequests.map((ref) => ({ ref, title, state: null, status: null })),
    )

    const known = threads
      .flatMap(({ id }) => pullRequestsOf(id))
      .map(({ ref, title, state }) => ({ ref, title, state, status: statusOf(ref, state) }))

    const unique = new Map<string, LeadPullRequest>(
      [...kept, ...known].map((one) => [referenceKey(one.ref), one]),
    )

    return Arr.sort(unique.values(), inOrder)
  }
})
