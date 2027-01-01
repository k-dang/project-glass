import {
  decisionSummary,
  holdsTurn,
  type NeedsYouItem,
  type PullRequestRef,
  referenceKey,
  type Thread,
} from "@glass/contracts"
import { DateTime, Equal, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { globalChat, globalChatOpenAtom } from "./globalChat"
import { itemsOf, selectedInboxItemAtom, watchedInboxAtom } from "./inboxArea"
import { titleOf } from "./inboxItem"
import { decisionView } from "./leadDecisions"
import { askedKey, requestKey, selectedRequestAtom, startedThread } from "./leadRequests"
import { isAboutNoThread, needsYouItemsAtom } from "./needsYou"
import { savedQueueAtom } from "./queue"
import { standingsAtom, unseenEndOf } from "./standing"
import { threadsAtom } from "./threadsArea"

export type Place =
  | { readonly in: "inbox"; readonly id: string }
  | { readonly in: "checkIn"; readonly id: string }
  | {
      readonly in: "lead"
      readonly leadId: string
      readonly card: string
      readonly plan: ReturnType<typeof decisionView> | null
    }
  | { readonly in: "thread"; readonly threadId: string; readonly answers: string | null }
  | { readonly in: "globalChat" }
  | { readonly in: "queue"; readonly ref: PullRequestRef }

export interface NextItem {
  readonly key: string
  readonly title: string
  readonly from: string | null
  readonly place: Place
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
    const card = askedKey(id)

    return [
      {
        key: card,
        title: isAboutNoThread(item) ? decisionSummary(question.decision) : name,
        from: byId(leadId)?.name ?? null,
        place: {
          in: "lead",
          leadId,
          card,
          plan: question.planDoc === undefined ? null : decisionView(item),
        },
      },
    ]
  }

  if (!Predicate.isTagged(item, "Thread")) return []

  const { thread, requests } = item
  const started = startedThread(threads, thread)
  const lead = byId(started?.startedBy)

  if (requests.length > 0 && lead !== undefined && lead.lead !== null)
    return requests.map((part) => {
      const card = requestKey(thread.id, part.requestId)

      return {
        key: card,
        title: thread.name,
        from: lead.name,
        place: { in: "lead", leadId: lead.id, card, plan: null },
      }
    })

  const request = requests.find(holdsTurn) ?? requests[0]

  const answers = Predicate.isTagged(request, "PermissionRequest") ? request.requestId : thread.id

  return [
    {
      key: `ask-${thread.id}`,
      title: thread.name,
      from: request === undefined ? "Didn't finish" : null,
      place: { in: "thread", threadId: thread.id, answers: request === undefined ? null : answers },
    },
  ]
}

export const nextItemsAtom = Atom.make((get): ReadonlyArray<NextItem> => {
  const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => nothing)
  const queue = Option.getOrElse(AsyncResult.value(get(savedQueueAtom)), () => nothing)
  const standingOf = get(standingsAtom)

  const blocking = itemsOf(get(watchedInboxAtom)).flatMap((item): ReadonlyArray<NextItem> =>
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

      const isResting =
        Predicate.isTagged(standing, "Idle") || Predicate.isTagged(standing, "Backgrounded")

      const ended = isResting ? unseenEndOf(standing) : null

      return thread.lead !== null && !asking.has(thread.id) && ended !== null
        ? [{ thread, at: DateTime.toEpochMillis(ended.at) }]
        : []
    })
    .toSorted((one, other) => one.at - other.at)
    .map(({ thread }): NextItem => ({
      key: `reply-${thread.id}`,
      title: "Unread reply",
      from: thread.name,
      place: { in: "thread", threadId: thread.id, answers: null },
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
}).pipe(Atom.withEquality(Equal.asEquivalence()))

export const isQueued = ({ place }: NextItem) => place.in === "queue"

const isOnlyRead = ({ place }: NextItem) => place.in === "thread" && place.answers === null

const isAnswerable = (item: NextItem) => !isQueued(item) && !isOnlyRead(item)

export const answersOf = (place: Place): string | null => {
  if (place.in === "queue") return null

  if (place.in === "globalChat") return globalChat.composerKey

  if (place.in === "lead") return place.card

  return place.in === "thread" ? place.answers : place.id
}

interface Cursor {
  readonly key: string
  readonly order: ReadonlyArray<string>
}

export const cursorAtom = Atom.make<Cursor | null>(null).pipe(Atom.keepAlive)

const itemAfter = (items: ReadonlyArray<NextItem>, cursor: Cursor | null): NextItem | undefined => {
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
      const key = askedKey(artifact.shown.artifact.of)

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

interface InView {
  readonly path: string
  readonly items: ReadonlyArray<NextItem>
  readonly viewed: string | null
}

export const followView = (was: InView, now: InView, cursor: Cursor | null) => {
  const backFromCheckIn = was.path.startsWith("/inbox/check-ins/") && now.path === "/inbox"
  const stayed = was.path === now.path || backFromCheckIn
  const order = now.items.map(({ key }) => key)
  const left = was.items.find(({ key }) => key === cursor?.key && !order.includes(key))

  if (left !== undefined && stayed) return { cursor, answered: isAnswerable(left) }

  const { viewed } = now
  const moved = (viewed !== was.viewed && !backFromCheckIn) || !stayed
  const justArrived = stayed && !was.items.some(({ key }) => key === viewed)
  const unviewed = stayed ? (cursor?.key ?? null) : null
  const follows = cursor === null || (moved && !justArrived)
  const key = follows && viewed !== null ? viewed : unviewed

  if (key === null) return { cursor: null, answered: false }

  return { cursor: order.includes(key) ? { key, order } : cursor, answered: false }
}
