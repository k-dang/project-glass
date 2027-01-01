import {
  type PullRequestRef,
  referenceKey,
  repositoryKey,
  type ThreadPullRequestState,
} from "@glass/contracts"
import { Array as Arr, Order } from "effect"
import { Atom } from "effect/reactivity"
import { statusOf } from "./pullRequestUrgency"
import { busyThreadsAtom } from "./standing"
import type { StatusLabel } from "./status"
import { isOpen } from "./ThreadPullRequest"
import { threadsOfLeadAtom, pullRequestsOfThreadAtom } from "./threadsArea"

export interface LeadPullRequest {
  readonly ref: PullRequestRef
  readonly title: string
  readonly state: ThreadPullRequestState
  readonly status: StatusLabel
}

export const inOrder: Order.Order<LeadPullRequest> = Order.combineAll([
  Order.mapInput(Order.Number, (pullRequest: LeadPullRequest) => (isOpen(pullRequest) ? 0 : 1)),
  Order.mapInput(Order.String, ({ ref }: LeadPullRequest) => repositoryKey(ref)),
  Order.mapInput(Order.flip(Order.Number), ({ ref }: LeadPullRequest) => ref.number),
])

export const pullRequestsOfLeadAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<LeadPullRequest> => {
    const pullRequestsOf = get(pullRequestsOfThreadAtom)

    const workedOn = new Set(
      Array.from(get(busyThreadsAtom))
        .flatMap(pullRequestsOf)
        .map(({ ref }) => referenceKey(ref)),
    )

    const unique = new Map(
      get(threadsOfLeadAtom(leadId))
        .flatMap(({ id }) => pullRequestsOf(id))
        .map((one) => [referenceKey(one.ref), one]),
    )

    return Arr.sort(
      Array.from(unique.values(), ({ ref, title, state }) => ({
        ref,
        title,
        state,
        status: statusOf(state, workedOn.has(referenceKey(ref))),
      })),
      inOrder,
    )
  }),
)

export const openPullRequestCountAtom = Atom.family((leadId: string) =>
  Atom.map(pullRequestsOfLeadAtom(leadId), (pullRequests) => pullRequests.filter(isOpen).length),
)
