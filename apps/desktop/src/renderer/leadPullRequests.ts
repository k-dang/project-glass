import {
  type PullRequestOpen,
  type PullRequestRef,
  referenceKey,
  repositoryKey,
  type Thread,
  type ThreadPullRequestState,
} from "@glass/contracts"
import { Array as Arr, Match, Order } from "effect"
import { Atom } from "effect/reactivity"
import { CircleDashed, GitPullRequestDraft } from "lucide-react"
import { busyThreadsAtom, pullRequestOpenLook, workingLook } from "./standing"
import {
  changesRequestedLabel,
  checksLabels,
  closedLabel,
  conflictsLabel,
  mergedLabel,
  type StatusLabel,
} from "./status"
import { isOpen } from "./ThreadPullRequest"
import { threadsOfLeadAtom, pullRequestsOfThreadAtom } from "./threadsArea"

const checksFailingLabel: StatusLabel = { ...checksLabels.failing, label: "Checks failing" }

export const openStatus = (
  { checks, isDraft, mergeConflict, changesRequested }: Omit<PullRequestOpen, "_tag" | "head">,
  threadIsWorking: boolean,
): StatusLabel => {
  if (mergeConflict === true) return conflictsLabel

  if (checks === "failing") return checksFailingLabel

  if (changesRequested) return changesRequestedLabel

  if (isDraft) return { label: "Draft", icon: GitPullRequestDraft, tone: "text-muted-foreground" }

  if (threadIsWorking) return { ...workingLook, label: "Thread still working" }

  if (checks === "running") return { ...checksLabels.running, label: "Checks running" }

  if (checks === "unavailable" && mergeConflict === null)
    return { ...checksLabels.unavailable, label: "Checks unavailable" }

  if (mergeConflict === null)
    return { label: "Conflicts unknown", icon: CircleDashed, tone: "text-muted-foreground" }

  return checks === "passing"
    ? { ...checksLabels.passing, label: "Checks passing" }
    : { ...pullRequestOpenLook, label: "Open" }
}

export interface LeadPullRequest {
  readonly ref: PullRequestRef
  readonly url: string
  readonly state: ThreadPullRequestState
  readonly status: StatusLabel
}

export const needsAttention = (status: StatusLabel) =>
  status === conflictsLabel || status === checksFailingLabel

export const inOrder: Order.Order<LeadPullRequest> = Order.combineAll([
  Order.mapInput(Order.Number, (pullRequest: LeadPullRequest) => (isOpen(pullRequest) ? 0 : 1)),
  Order.mapInput(Order.String, ({ ref }: LeadPullRequest) => repositoryKey(ref)),
  Order.mapInput(Order.flip(Order.Number), ({ ref }: LeadPullRequest) => ref.number),
])

export const leadPullRequestsAtom = Atom.make((get) => {
  const pullRequestsOf = get(pullRequestsOfThreadAtom)

  const workedOn = new Set(
    Array.from(get(busyThreadsAtom))
      .flatMap(pullRequestsOf)
      .map(({ ref }) => referenceKey(ref)),
  )

  const statusOf = (ref: PullRequestRef, state: ThreadPullRequestState) =>
    Match.valueTags(state, {
      Open: (open) => openStatus(open, workedOn.has(referenceKey(ref))),
      Merged: () => mergedLabel,
      Closed: () => closedLabel,
    })

  return (threads: ReadonlyArray<Thread>): ReadonlyArray<LeadPullRequest> => {
    const unique = new Map(
      threads.flatMap(({ id }) => pullRequestsOf(id)).map((one) => [referenceKey(one.ref), one]),
    )

    return Arr.sort(
      Array.from(unique.values(), ({ ref, url, state }) => ({
        ref,
        url,
        state,
        status: statusOf(ref, state),
      })),
      inOrder,
    )
  }
})

export const openPullRequestCountAtom = Atom.family((leadId: string) =>
  Atom.make(
    (get) => get(leadPullRequestsAtom)(get(threadsOfLeadAtom(leadId))).filter(isOpen).length,
  ),
)
