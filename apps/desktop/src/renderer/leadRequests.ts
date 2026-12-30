import {
  awaitedBy,
  leadThreadName,
  type LeadThread,
  NeedsYouLeadThread,
  NeedsYouThread,
} from "@glass/contracts"
import { Option, Predicate, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { localStorageBooleanAtom } from "./localStorageBooleanAtom"
import { needsYouItemsAtom } from "./needsYou"
import { selectedKeyAtom } from "./selectedKey"
import { type LeadPullRequest, leadPullRequestsAtom, readyLook } from "./leadPullRequests"
import { settledThreadsAtom } from "./standing"
import { threadsAtom, threadsOfLeadAtom } from "./threadsArea"

export const minimisedKey = (leadId: string) => `glass.leadRequestsMinimised.${leadId}`

export const minimisedAtom = Atom.family((leadId: string) =>
  localStorageBooleanAtom(minimisedKey(leadId)),
)

interface AskedThread {
  readonly key: string
  readonly item: NeedsYouLeadThread
}

const needsDecision = ({ item }: AskedThread) => Predicate.isTagged(item.reason, "NeedsYou")

const isStalled = ({ item }: AskedThread) => Predicate.isTagged(item.reason, "Stalled")

const requestsWith = <Request extends { readonly key: string }>(
  requests: ReadonlyArray<Request>,
  asked: ReadonlyArray<AskedThread>,
) => ({
  requests,
  asked,
  asks: [...requests, ...asked],
  waiting: requests.length + asked.filter(needsDecision).length,
  stalled: asked.filter(isStalled).length,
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
          key: `request-${thread.id}-${part.requestId}`,
          thread,
          started,
          part,
        }))
      })

    const asked = items
      .filter(Schema.is(NeedsYouLeadThread))
      .filter(({ lead }) => lead.id === leadId)
      .map((item) => ({ key: `thread-${item.id}`, item }))

    return requestsWith(requests, [...asked.filter(needsDecision), ...asked.filter(isStalled)])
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
    )
  }),
)

export const selectedRequestAtom = Atom.family((leadId: string) =>
  selectedKeyAtom(Atom.map(leadRequestsAtom(leadId), ({ asks }) => asks.map(({ key }) => key))),
)

export const hasLeadRequestsAtom = Atom.family((leadId: string) =>
  Atom.map(dockedRequestsAtom(leadId), ({ asks }) => asks.length > 0),
)

export type LeadThreadGroup = "Ready to merge" | "In progress" | "Not started" | "Settled"

export interface GroupedThread {
  readonly one: LeadThread
  readonly name: string
  readonly group: LeadThreadGroup
  readonly asks: boolean
  readonly pullRequests: ReadonlyArray<LeadPullRequest>
  readonly waitsFor: string | undefined
}

export const groupedThreadsAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<GroupedThread> => {
    const { requests, asked } = get(leadRequestsAtom(leadId))

    const needing = new Set([
      ...requests.map(({ started }) => started.id),
      ...asked.map(({ item }) => item.id),
    ])

    const deciding = new Set(asked.filter(needsDecision).map(({ item }) => item.id))

    const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])
    const settled = get(settledThreadsAtom)
    const pullRequestsOf = get(leadPullRequestsAtom)
    const all = get(threadsOfLeadAtom(leadId))

    return all.flatMap((one): ReadonlyArray<GroupedThread> => {
      const thread = threads.find(({ id }) => id === one.id)

      const asks = needing.has(one.id)

      if (one.unstarted === null && (asks || thread === undefined)) return []

      const pullRequests = thread === undefined ? [] : pullRequestsOf([one], [thread])

      const group = () => {
        if (one.unstarted !== null) return "Not started"

        if (settled.has(one.id)) return "Settled"

        return pullRequests.some(({ status }) => status === readyLook)
          ? "Ready to merge"
          : "In progress"
      }

      const awaited = awaitedBy(one, all)

      return [
        {
          one,
          name: leadThreadName(one, threads),
          group: group(),
          asks,
          pullRequests,
          waitsFor: deciding.has(one.id)
            ? "your answer"
            : awaited && leadThreadName(awaited, threads),
        },
      ]
    })
  }),
)
