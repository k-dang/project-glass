import type { InboxItems } from "@glass/contracts"
import type { Stream } from "effect"
import { until } from "./until.ts"

export const inboxWhen = <E>(
  client: { readonly WatchInbox: () => Stream.Stream<InboxItems, E> },
  arrived: (items: InboxItems) => boolean,
) => until(client.WatchInbox(), arrived)
