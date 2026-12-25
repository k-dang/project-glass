import type { NeedsYouItems } from "@glass/contracts"
import { Predicate, type Stream } from "effect"
import { until } from "./until.ts"

export const needsYouWhen = <E>(
  client: { readonly WatchNeedsYou: () => Stream.Stream<NeedsYouItems, E> },
  arrived: (items: NeedsYouItems) => boolean,
) => until(client.WatchNeedsYou(), arrived)

export const threadItem = (items: NeedsYouItems, threadId: string) =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "Thread") && item.thread.id === threadId ? [item] : [],
  )[0]

export const requestsOf = (items: NeedsYouItems, threadId: string) =>
  threadItem(items, threadId)?.requests ?? []

export const listsUnfinished = (threadId: string) => (items: NeedsYouItems) =>
  threadItem(items, threadId)?.requests.length === 0
