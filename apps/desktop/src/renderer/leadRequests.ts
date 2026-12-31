import { NeedsYouLeadQuestion, NeedsYouReport, NeedsYouThread, type Thread } from "@glass/contracts"
import { Option, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { localStorageBooleanAtom } from "./localStorageBooleanAtom"
import { needsYouItemsAtom } from "./needsYou"
import { selectedKeyAtom } from "./selectedKey"
import { type LeadPullRequest, leadPullRequestsAtom } from "./leadPullRequests"
import { settledThreadsAtom } from "./standing"
import { isOpen } from "./ThreadPullRequest"
import { threadsAtom, threadsOfLeadAtom } from "./threadsArea"

export const minimisedKey = (leadId: string) => `glass.leadRequestsMinimised.${leadId}`

export const minimisedAtom = Atom.family((leadId: string) =>
  localStorageBooleanAtom(minimisedKey(leadId)),
)

interface AskedThread {
  readonly _tag: "Asked"
  readonly key: string
  readonly item: NeedsYouLeadQuestion
}

interface UnreadReport {
  readonly _tag: "Report"
  readonly key: string
  readonly report: NeedsYouReport
}

const requestsWith = <Request extends { readonly key: string }>(
  requests: ReadonlyArray<Request>,
  asked: ReadonlyArray<AskedThread>,
  reports: ReadonlyArray<UnreadReport>,
) => ({
  requests,
  asked,
  reports,
  asks: [...requests, ...asked, ...reports],
})

export const leadRequestsAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const items = get(needsYouItemsAtom)

    const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])

    const requests = items
      .filter(Schema.is(NeedsYouThread))
      .flatMap(({ thread, requests: parts }) => {
        const { sideChat } = thread
        const started = sideChat === null ? thread : threads.find(({ id }) => id === sideChat.of)

        if (started?.startedBy !== leadId) return []

        return parts.map((part) => ({
          _tag: "Request" as const,
          key: `request-${thread.id}-${part.requestId}`,
          thread,
          started,
          part,
        }))
      })

    const asked = items
      .filter(Schema.is(NeedsYouLeadQuestion))
      .filter((item) => item.leadId === leadId)
      .map((item) => ({ _tag: "Asked" as const, key: `thread-${item.id}`, item }))

    const reports = items
      .filter(Schema.is(NeedsYouReport))
      .filter((report) => report.leadId === leadId)
      .map((report) => ({ _tag: "Report" as const, key: `report-${report.turnId}`, report }))

    return requestsWith(requests, asked, reports)
  }),
)

export const dockedRequestsAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const found = get(leadRequestsAtom(leadId))
    const { open, shown } = get(artifactViewAtom)

    if (!open || shown?.threadId !== leadId || shown.artifact.kind !== "decision") return found

    const { of } = shown.artifact

    return requestsWith(
      found.requests,
      found.asked.filter(({ item }) => item.id !== of),
      found.reports,
    )
  }),
)

export const selectedRequestAtom = Atom.family((leadId: string) =>
  selectedKeyAtom(Atom.map(leadRequestsAtom(leadId), ({ asks }) => asks.map(({ key }) => key))),
)

export const hasLeadRequestsAtom = Atom.family((leadId: string) =>
  Atom.map(dockedRequestsAtom(leadId), ({ asks }) => asks.length > 0),
)

export type LeadThreadGroup = "Open PRs" | "In progress" | "Settled"

export interface GroupedThread {
  readonly thread: Thread
  readonly group: LeadThreadGroup
  readonly pullRequests: ReadonlyArray<LeadPullRequest>
}

export const groupedThreadsAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<GroupedThread> => {
    const { requests, asked } = get(leadRequestsAtom(leadId))

    const needing = new Set([
      ...requests.map(({ started }) => started.id),
      ...asked.map(({ item }) => item.id),
    ])

    const settled = get(settledThreadsAtom)
    const pullRequestsOf = get(leadPullRequestsAtom)

    return get(threadsOfLeadAtom(leadId))
      .filter(({ id }) => !needing.has(id))
      .map((thread) => {
        const pullRequests = pullRequestsOf([thread])

        const group = () => {
          if (settled.has(thread.id)) return "Settled"

          return pullRequests.some(isOpen) ? "Open PRs" : "In progress"
        }

        return { thread, group: group(), pullRequests }
      })
  }),
)
