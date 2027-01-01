import { NeedsYouLeadQuestion, NeedsYouThread, type Thread } from "@glass/contracts"
import { Option, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { localStorageBooleanAtom } from "./localStorageBooleanAtom"
import { needsYouItemsAtom } from "./needsYou"
import { selectedKeyAtom } from "./selectedKey"
import { settledThreadsAtom } from "./standing"
import { threadsAtom, threadsOfLeadAtom } from "./threadsArea"

export const minimisedKey = (leadId: string) => `glass.leadRequestsMinimised.${leadId}`

export const minimisedAtom = Atom.family((leadId: string) =>
  localStorageBooleanAtom(minimisedKey(leadId)),
)

export const requestKey = (threadId: string, requestId: string) =>
  `request-${threadId}-${requestId}`

export const askedKey = (threadId: string) => `thread-${threadId}`

export const startedThread = (threads: ReadonlyArray<Thread>, thread: Thread) =>
  thread.sideChat === null ? thread : threads.find(({ id }) => id === thread.sideChat?.of)

interface AskedThread {
  readonly key: string
  readonly item: NeedsYouLeadQuestion
}

const requestsWith = <Request extends { readonly key: string }>(
  requests: ReadonlyArray<Request>,
  asked: ReadonlyArray<AskedThread>,
) => ({
  requests,
  asked,
  asks: [...requests, ...asked],
})

export const leadRequestsAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const items = get(needsYouItemsAtom)

    const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])

    const requests = items
      .filter(Schema.is(NeedsYouThread))
      .flatMap(({ thread, requests: parts }) => {
        const started = startedThread(threads, thread)

        if (started?.startedBy !== leadId) return []

        return parts.map((part) => ({
          key: requestKey(thread.id, part.requestId),
          thread,
          started,
          part,
        }))
      })

    const asked = items
      .filter(Schema.is(NeedsYouLeadQuestion))
      .filter((item) => item.leadId === leadId)
      .map((item) => ({ key: askedKey(item.id), item }))

    return requestsWith(requests, asked)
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

export type LeadThreadGroup = "In progress" | "Settled"

export interface GroupedThread {
  readonly thread: Thread
  readonly group: LeadThreadGroup
}

export const groupedThreadsAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<GroupedThread> => {
    const { requests, asked } = get(leadRequestsAtom(leadId))

    const needing = new Set([
      ...requests.map(({ started }) => started.id),
      ...asked.map(({ item }) => item.id),
    ])

    const settled = get(settledThreadsAtom)

    return get(threadsOfLeadAtom(leadId))
      .filter(({ id }) => !needing.has(id))
      .map((thread) => ({ thread, group: settled.has(thread.id) ? "Settled" : "In progress" }))
  }),
)
