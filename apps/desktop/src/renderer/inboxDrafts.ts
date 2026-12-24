import { Match } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type AnswerDrafts, draftKey } from "./answerDraft"
import { watchedInboxAtom } from "./inboxArea"
import { inboxItemKey, issueAskKey, requestsOf } from "./inboxItem"

export const inboxDraftsAtom = Atom.make((get) => {
  const drafts: AnswerDrafts = new Map()
  get.subscribe(watchedInboxAtom, (status) => {
    if (!AsyncResult.isSuccess(status)) return

    const pending = new Set(
      status.value.flatMap((item) => {
        const conversation = inboxItemKey(item)

        const ids = Match.value(item).pipe(
          Match.tag("AgentInput", ({ id }) => [id]),
          Match.tag("Issue", (issue) => [issueAskKey(issue)]),
          Match.orElse((other) => requestsOf(other).map((part) => part.requestId)),
        )

        return ids.map((id) => draftKey(conversation, id))
      }),
    )

    for (const key of drafts.keys()) if (!pending.has(key)) drafts.delete(key)
  })

  return drafts
}).pipe(Atom.keepAlive)
