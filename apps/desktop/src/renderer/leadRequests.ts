import { InboxIssue, InboxThread, type InboxItems } from "@glass/contracts"
import { Option, Predicate, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type InboxResult, shownInboxAtom, watchedInboxAtom } from "./inboxArea"
import { waitingRequests } from "./standing"

const requestsIn = (inboxAtom: Atom.Atom<InboxResult>) => (leadId: string) =>
  Atom.make((get) => {
    const inbox: InboxItems = Option.getOrElse(AsyncResult.value(get(inboxAtom)), () => [])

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
  })

export const leadRequestsAtom = Atom.family(requestsIn(watchedInboxAtom))

export const dockRequestsAtom = Atom.family(requestsIn(shownInboxAtom))
