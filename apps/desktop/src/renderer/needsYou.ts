import {
  NeedsYouGlobalChat,
  NeedsYouLeadQuestion,
  type NeedsYouItems,
  NeedsYouThread,
  type TurnSeen,
} from "@glass/contracts"
import { Option, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Backend, backendRuntime, watchBackend } from "./backend"

export const watchedNeedsYouAtom = watchBackend((backend) => backend.WatchNeedsYou()).pipe(
  Atom.keepAlive,
)

export const needsYouItemsAtom = Atom.make((get): NeedsYouItems =>
  Option.getOrElse(AsyncResult.value(get(watchedNeedsYouAtom)), (): NeedsYouItems => []),
)

export const threadsNeedYouAtom = Atom.make((get) =>
  get(needsYouItemsAtom).some(Schema.is(Schema.Union([NeedsYouThread, NeedsYouLeadQuestion]))),
)

export const globalChatWaitingAtom = Atom.make((get) =>
  get(needsYouItemsAtom).some(Schema.is(NeedsYouGlobalChat)),
)

export const markTurnSeenAtom = backendRuntime.fn((seen: TurnSeen) =>
  Backend.use((backend) => backend.MarkTurnSeen(seen)),
)

export const isAboutNoThread = ({ id, leadId }: NeedsYouLeadQuestion) => id === leadId
