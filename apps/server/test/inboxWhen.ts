import type { InboxItems } from "@glass/contracts"
import { Predicate, type Stream } from "effect"
import { until } from "./until.ts"

export const inboxWhen = <E>(
  client: { readonly WatchInbox: () => Stream.Stream<InboxItems, E> },
  arrived: (items: InboxItems) => boolean,
) => until(client.WatchInbox(), arrived)

export const issueItem = (items: InboxItems, leadId: string) =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "Issue") && item.lead.id === leadId ? [item] : [],
  )[0]

export const threadItem = (items: InboxItems, threadId: string) =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "Thread") && item.thread.id === threadId ? [item] : [],
  )[0]

export const requestsOf = (items: InboxItems, threadId: string) =>
  threadItem(items, threadId)?.reasons.flatMap((reason) =>
    Predicate.isTagged(reason, "WaitingRequests") ? reason.requests : [],
  ) ?? []
