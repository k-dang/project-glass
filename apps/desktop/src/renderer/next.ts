import {
  decisionSummary,
  type NeedsYouItem,
  type PullRequestRef,
  referenceKey,
  type Thread,
} from "@glass/contracts"
import { DateTime, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { globalChatOpenAtom } from "./globalChat"
import { selectedInboxItemAtom, watchedInboxAtom } from "./inboxArea"
import { titleOf } from "./inboxItem"
import { selectedRequestAtom } from "./leadRequests"
import { isAboutNoThread, needsYouItemsAtom } from "./needsYou"
import { savedQueueAtom } from "./queue"
import { standingsAtom } from "./standing"
import { threadsAtom } from "./threadsArea"

export type Place =
  | { readonly in: "inbox"; readonly id: string }
  | { readonly in: "checkIn"; readonly id: string }
  | {
      readonly in: "lead"
      readonly leadId: string
      readonly card: string
    }
  | { readonly in: "plan"; readonly leadId: string; readonly card: string; readonly of: string }
  | { readonly in: "thread"; readonly threadId: string; readonly request: string | null }
  | { readonly in: "globalChat" }
  | { readonly in: "queue"; readonly ref: PullRequestRef }

export interface NextItem {
  readonly key: string
  readonly title: string
  readonly from: string | null
  readonly place: Place
  readonly clearsWhenSeen?: true
}

const nothing: ReadonlyArray<never> = []

const itemsNeeding = (
  threads: ReadonlyArray<Thread>,
  item: NeedsYouItem,
): ReadonlyArray<NextItem> => {
  const byId = (id: string | null | undefined) => threads.find((thread) => thread.id === id)

  if (Predicate.isTagged(item, "GlobalChat"))
    return [
      { key: "global-chat", title: "Question", from: "Global chat", place: { in: "globalChat" } },
    ]

  if (Predicate.isTagged(item, "LeadQuestion")) {
    const { id, leadId, name, question } = item
    const card = `thread-${id}`
    const plan = question.planDoc !== undefined

    return [
      {
        key: card,
        title: isAboutNoThread(item) ? decisionSummary(question.decision) : name,
        from: byId(leadId)?.name ?? null,
        place: plan ? { in: "plan", leadId, card, of: id } : { in: "lead", leadId, card },
      },
    ]
  }

  if (!Predicate.isTagged(item, "Thread")) return []

  const { thread, requests } = item
  const started = thread.sideChat === null ? thread : byId(thread.sideChat.of)
  const lead = byId(started?.startedBy)

  if (requests.length > 0 && lead !== undefined && lead.lead !== null)
    return requests.map((part) => {
      const card = `request-${thread.id}-${part.requestId}`

      return {
        key: card,
        title: thread.name,
        from: lead.name,
        place: { in: "lead", leadId: lead.id, card },
      }
    })

  return [
    {
      key: `ask-${thread.id}`,
      title: thread.name,
      from: requests.length === 0 ? "Didn't finish" : null,
      place: { in: "thread", threadId: thread.id, request: requests[0]?.requestId ?? null },
      ...(requests.length === 0 && { clearsWhenSeen: true }),
    },
  ]
}

export const nextItemsAtom = Atom.make((get): ReadonlyArray<NextItem> => {
  const inbox = Option.getOrElse(AsyncResult.value(get(watchedInboxAtom)), () => nothing)
  const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => nothing)
  const queue = Option.getOrElse(AsyncResult.value(get(savedQueueAtom)), () => nothing)
  const standingOf = get(standingsAtom)

  const blocking = inbox.flatMap((item): ReadonlyArray<NextItem> =>
    "blocking" in item && item.blocking
      ? [
          {
            key: `inbox-${item.id}`,
            title: titleOf(item),
            from: item.askedBy,
            place: { in: Predicate.isTagged(item, "CheckIn") ? "checkIn" : "inbox", id: item.id },
          },
        ]
      : [],
  )

  const asks = get(needsYouItemsAtom).flatMap((item) => itemsNeeding(threads, item))

  const asking = new Set(
    asks.flatMap(({ place }) => {
      if (place.in === "thread") return [place.threadId]

      return "leadId" in place ? [place.leadId] : []
    }),
  )

  const replies = threads
    .flatMap((thread) => {
      const standing = standingOf(thread.id)

      return thread.lead !== null &&
        !asking.has(thread.id) &&
        (Predicate.isTagged(standing, "Idle") || Predicate.isTagged(standing, "Backgrounded")) &&
        standing.unseen &&
        standing.ended !== null
        ? [{ thread, at: DateTime.toEpochMillis(standing.ended.at) }]
        : []
    })
    .toSorted((one, other) => one.at - other.at)
    .map(({ thread }): NextItem => ({
      key: `reply-${thread.id}`,
      title: "Unread reply",
      from: thread.name,
      place: { in: "thread", threadId: thread.id, request: null },
      clearsWhenSeen: true,
    }))

  return [
    ...blocking,
    ...asks,
    ...replies,
    ...queue.map(({ pullRequest }): NextItem => ({
      key: `queue-${referenceKey(pullRequest.ref)}`,
      title: pullRequest.title,
      from: "Queue",
      place: { in: "queue", ref: pullRequest.ref },
    })),
  ]
})

export const isQueued = ({ place }: NextItem) => place.in === "queue"

interface Cursor {
  readonly key: string
  readonly order: ReadonlyArray<string>
}

export const cursorAtom = Atom.make<Cursor | null>(null).pipe(Atom.keepAlive)

export const itemAfter = (
  items: ReadonlyArray<NextItem>,
  cursor: Cursor | null,
): NextItem | undefined => {
  if (cursor === null) return items[0]

  const at = items.findIndex(({ key }) => key === cursor.key)

  if (at !== -1) return items[(at + 1) % items.length]

  const following = cursor.order.slice(cursor.order.indexOf(cursor.key) + 1)

  return following.flatMap((key) => items.filter((item) => item.key === key))[0] ?? items[0]
}

export const upcomingAtom = Atom.make((get) => itemAfter(get(nextItemsAtom), get(cursorAtom)))

export const viewedKeyAtom = Atom.family((path: string) =>
  Atom.make((get): string | null => {
    const items = get(nextItemsAtom)
    const has = (key: string) => items.some((item) => item.key === key)
    const artifact = get(artifactViewAtom)

    if (get(globalChatOpenAtom) && has("global-chat")) return "global-chat"

    if (artifact.open && artifact.shown?.artifact.kind === "decision") {
      const key = `thread-${artifact.shown.artifact.of}`

      if (has(key)) return key
    }

    const selected = get(selectedInboxItemAtom)

    const at = ({ key, place }: NextItem) => {
      if (place.in === "inbox") return path === "/inbox" && place.id === selected

      if (place.in === "checkIn")
        return (
          path === `/inbox/check-ins/${place.id}` || (path === "/inbox" && place.id === selected)
        )

      if (place.in === "queue")
        return path === `/reviews/${place.ref.owner}/${place.ref.repo}/${place.ref.number}`

      if (place.in === "thread") return path === `/threads/${place.threadId}`

      return (
        place.in !== "globalChat" &&
        path === `/threads/${place.leadId}` &&
        get(selectedRequestAtom(place.leadId)) === key
      )
    }

    return items.find(at)?.key ?? null
  }),
)
