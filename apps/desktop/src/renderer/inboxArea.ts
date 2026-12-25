import type { InboxItems } from "@glass/contracts"
import { type Cause, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type BackendError, watchBackend } from "./backend"

export const watchedInboxAtom = watchBackend((backend) => backend.WatchInbox()).pipe(Atom.keepAlive)

export type InboxResult = AsyncResult.AsyncResult<
  InboxItems,
  BackendError | Cause.NoSuchElementError
>

export const inboxCountAtom = Atom.make((get): Option.Option<number> => {
  const result = get(watchedInboxAtom)

  return AsyncResult.isSuccess(result) ? Option.some(result.value.length) : Option.none()
})
