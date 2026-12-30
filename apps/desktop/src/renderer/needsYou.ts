import {
  type DecisionQuestion,
  NeedsYouGlobalChat,
  NeedsYouIssue,
  type NeedsYouItem,
  type NeedsYouItems,
  NeedsYouThread,
  type TurnSeen,
} from "@glass/contracts"
import { Match, Option, Predicate, Schema } from "effect"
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
  get(needsYouItemsAtom).some(Schema.is(Schema.Union([NeedsYouThread, NeedsYouIssue]))),
)

export const globalChatWaitingAtom = Atom.make((get) =>
  get(needsYouItemsAtom).some(Schema.is(NeedsYouGlobalChat)),
)

export const markTurnSeenAtom = backendRuntime.fn((seen: TurnSeen) =>
  Backend.use((backend) => backend.MarkTurnSeen(seen)),
)

export const issueAskKey = ({ lead, number, reason }: NeedsYouIssue) =>
  JSON.stringify([lead.id, number, reason])

export const questionDraftKey = ({ lead, number }: NeedsYouIssue, question: DecisionQuestion) =>
  JSON.stringify([lead.id, number, question])

const draftKeysOf = (item: NeedsYouItem) =>
  Match.valueTags(item, {
    Thread: ({ thread, requests }) =>
      requests.map(({ requestId }) => draftKey(thread.id, requestId)),
    Issue: (issue) =>
      Predicate.isTagged(issue.reason, "NeedsYou")
        ? issue.reason.decision.questions.map((question) => questionDraftKey(issue, question))
        : [],
    GlobalChat: () => [],
  })

export const needsYouDraftsAtom = answerDraftsAtom(watchedNeedsYouAtom, draftKeysOf)
