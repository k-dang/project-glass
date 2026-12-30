import {
  type Issue,
  type PullRequestOpen,
  type PullRequestRef,
  referenceKey,
  repositoryKey,
  readyAt,
  type Thread,
  type ThreadPullRequestState,
} from "@glass/contracts"
import { Array as Arr, Match, Option, Order } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { CircleDashed, Eye, GitPullRequestDraft } from "lucide-react"
import { busyThreadsAtom, workingLook } from "./standing"
import {
  changesRequestedLabel,
  checksLabels,
  closedLabel,
  conflictsLabel,
  mergedLabel,
  type StatusLabel,
} from "./status"
import { isOpen } from "./ThreadPullRequest"
import {
  leadIssuesAtom,
  pullRequestsOfThreadAtom,
  threadPullRequestsAtom,
  threadsAtom,
} from "./threadsArea"

export const readyLook: StatusLabel = { ...checksLabels.passing, label: "Ready for you" }

const uncheckedLook: StatusLabel = {
  label: "Lead hasn't checked it",
  icon: Eye,
  tone: "text-muted-foreground",
}

export const openStatus = (
  { checks, isDraft, mergeConflict, changesRequested }: Omit<PullRequestOpen, "_tag" | "head">,
  { threadIsWorking, leadChecked }: { threadIsWorking: boolean; leadChecked: boolean },
): StatusLabel => {
  if (mergeConflict === true) return conflictsLabel

  if (checks === "failing") return { ...checksLabels.failing, label: "Checks failing" }

  if (changesRequested) return changesRequestedLabel

  if (isDraft) return { label: "Draft", icon: GitPullRequestDraft, tone: "text-muted-foreground" }

  if (threadIsWorking) return { ...workingLook, label: "Thread still working" }

  if (checks === "running") return { ...checksLabels.running, label: "Checks running" }

  if (checks === "unavailable" && mergeConflict === null)
    return { ...checksLabels.unavailable, label: "Checks unavailable" }

  if (mergeConflict === null)
    return { label: "Conflicts unknown", icon: CircleDashed, tone: "text-muted-foreground" }

  return leadChecked ? readyLook : uncheckedLook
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

const checkedByLead = (
  issues: ReadonlyArray<Issue>,
  ref: PullRequestRef,
  { head }: PullRequestOpen,
) => issues.some(({ standing }) => readyAt(standing, ref, head) !== undefined)

export const leadPullRequestsAtom = Atom.make((get) => {
  const pullRequestsOf = get(pullRequestsOfThreadAtom)
  const byThread = Option.getOrUndefined(AsyncResult.value(get(threadPullRequestsAtom)))

  const followed = new Map(
    Array.from(byThread?.values() ?? [])
      .flat()
      .map((one) => [referenceKey(one.ref), one]),
  )

  const workedOn = new Set(
    Array.from(get(busyThreadsAtom))
      .flatMap(pullRequestsOf)
      .map(({ ref }) => referenceKey(ref)),
  )

  const statusOf = (
    issues: ReadonlyArray<Issue>,
    ref: PullRequestRef,
    state: ThreadPullRequestState,
  ) =>
    Match.valueTags(state, {
      Open: (open) =>
        openStatus(open, {
          threadIsWorking: workedOn.has(referenceKey(ref)),
          leadChecked: checkedByLead(issues, ref, open),
        }),
      Merged: () => mergedLabel,
      Closed: () => closedLabel,
    })

  return (
    issues: ReadonlyArray<Issue>,
    threads: ReadonlyArray<Thread>,
  ): ReadonlyArray<LeadPullRequest> => {
    const kept = issues.flatMap(({ pullRequests, title }) =>
      pullRequests.map((ref) => followed.get(referenceKey(ref)) ?? { ref, title, state: null }),
    )

    const known = threads.flatMap(({ id }) => pullRequestsOf(id))
    const unique = new Map([...kept, ...known].map((one) => [referenceKey(one.ref), one]))

    return Arr.sort(
      Array.from(unique.values(), ({ ref, title, state }) => ({
        ref,
        title,
        state,
        status: state && statusOf(issues, ref, state),
      })),
      inOrder,
    )
  }
})

export const pullRequestsOfLeadAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])
    const started = threads.filter(({ startedBy }) => startedBy === leadId)

    return get(leadPullRequestsAtom)(get(leadIssuesAtom(leadId)), started)
  }),
)

export const readyPullRequestCountAtom = Atom.family((leadId: string) =>
  Atom.map(
    pullRequestsOfLeadAtom(leadId),
    (pullRequests) => pullRequests.filter(({ status }) => status === readyLook).length,
  ),
)
