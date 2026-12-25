import {
  InboxGlobalChat,
  InboxIssue,
  type InboxItem,
  type InboxItems,
  InboxThread,
  type TurnSeen,
} from "@glass/contracts"
import { type Cause, Option, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type BackendError, Backend, backendRuntime, watchBackend } from "./backend"

export const watchedInboxAtom = watchBackend((backend) => backend.WatchInbox()).pipe(Atom.keepAlive)

export type InboxResult = AsyncResult.AsyncResult<
  InboxItems,
  BackendError | Cause.NoSuchElementError
>

const inboxHasAtom = (isWanted: (item: InboxItem) => boolean) =>
  Atom.make((get) =>
    Option.exists(AsyncResult.value(get(watchedInboxAtom)), (items) => items.some(isWanted)),
  )

export const threadsNeedYouAtom = inboxHasAtom(Schema.is(Schema.Union([InboxThread, InboxIssue])))

export const globalChatWaitingAtom = inboxHasAtom(Schema.is(InboxGlobalChat))

export const inboxCountAtom = Atom.make((get): Option.Option<number> => {
  const result = get(watchedInboxAtom)

  return AsyncResult.isSuccess(result) ? Option.some(result.value.length) : Option.none()
})

export const markTurnSeenAtom = backendRuntime.fn((seen: TurnSeen) =>
  Backend.use((backend) => backend.MarkTurnSeen(seen)),
)
