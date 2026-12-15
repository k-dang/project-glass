import { InboxIssue, InboxThread, type InboxItems } from "@glass/contracts"
import { Option, Predicate, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { watchedInboxAtom } from "./inboxArea"
import { waitingRequests } from "./standing"

export const pickedRequestAtom = Atom.family((_leadId: string) =>
  Atom.make<string | null>(null).pipe(Atom.keepAlive),
)

export const leadRequestsAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const inbox: InboxItems = Option.getOrElse(AsyncResult.value(get(watchedInboxAtom)), () => [])

    const requests = inbox
      .filter(Schema.is(InboxThread))
      .filter((item) => item.thread.startedBy === leadId)
      .flatMap((item) =>
        waitingRequests(item).map((part) => ({
          key: `request-${item.thread.id}-${part.requestId}`,
          thread: item.thread,
          part,
        })),
      )

    const issues = inbox
      .filter(Schema.is(InboxIssue))
      .filter(
        (item) =>
          item.lead.id === leadId &&
          (Predicate.isTagged(item.reason, "NeedsYou") || item.reason.review !== undefined),
      )
      .map((issue) => ({ key: `issue-${issue.number}`, issue }))

    const asks = [...requests, ...issues]

    return { requests, issues, asks }
  }),
)
