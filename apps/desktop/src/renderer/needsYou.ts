import {
  NeedsYouGlobalChat,
  NeedsYouLeadQuestion,
  type NeedsYouItem,
  type NeedsYouItems,
  NeedsYouThread,
  type TurnSeen,
} from "@glass/contracts"
import { Match, Option, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { answerDraftsAtom, draftKey } from "./answerDraft"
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

export const isAboutNoThread = ({ id, lead }: NeedsYouLeadQuestion) => id === lead.id

export const leadQuestionKey = ({ id, question }: NeedsYouLeadQuestion) =>
  JSON.stringify([id, question])

const draftKeysOf = (item: NeedsYouItem) =>
  Match.valueTags(item, {
    Thread: ({ thread, requests }) =>
      requests.map(({ requestId }) => draftKey(thread.id, requestId)),
    LeadQuestion: () => [],
    GlobalChat: () => [],
  })

export const needsYouDraftsAtom = answerDraftsAtom(watchedNeedsYouAtom, draftKeysOf)
