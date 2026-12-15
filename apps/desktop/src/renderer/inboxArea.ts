import {
  type InboxItem,
  type InboxItems,
  InboxThread,
  referenceKey,
  type TurnSeen,
} from "@glass/contracts"
import { type Cause, Option, Predicate, Schema, Stream } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type BackendError, Backend, backendRuntime } from "./backend"
import { sentMergesAtom } from "./merges"

const inboxAtom = backendRuntime
  .atom(Stream.unwrap(Backend.useSync((backend) => backend.WatchInbox())))
  .pipe(Atom.keepAlive)

const asksForOneOf = (merges: ReadonlySet<string>, item: InboxItem) =>
  Predicate.isTagged(item, "Issue") &&
  Predicate.isTagged(item.reason, "NeedsYou") &&
  item.reason.merge !== undefined &&
  merges.has(referenceKey(item.reason.merge.pullRequest))

export const watchedInboxAtom = Atom.readable(
  (get) => {
    const sent = get(sentMergesAtom)

    return AsyncResult.map(get(inboxAtom), (items): InboxItems =>
      items.filter((item) => !asksForOneOf(sent, item)),
    )
  },
  (refresh) => refresh(inboxAtom),
).pipe(Atom.keepAlive)

export const pickedAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)

export type InboxResult = AsyncResult.AsyncResult<
  InboxItems,
  BackendError | Cause.NoSuchElementError
>

export const threadsInInboxAtom = Atom.make(
  (get): ReadonlyMap<string, InboxThread> =>
    new Map(
      Option.getOrElse(AsyncResult.value(get(watchedInboxAtom)), (): InboxItems => [])
        .filter(Schema.is(InboxThread))
        .map((item) => [item.thread.id, item]),
    ),
)

export const inboxCountAtom = Atom.make((get): Option.Option<number> => {
  const result = get(watchedInboxAtom)

  return AsyncResult.isSuccess(result) ? Option.some(result.value.length) : Option.none()
})

export const markTurnSeenAtom = backendRuntime.fn((seen: TurnSeen) =>
  Backend.use((backend) => backend.MarkTurnSeen(seen)),
)
