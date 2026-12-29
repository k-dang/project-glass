import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { NeedsYouIssue } from "@glass/contracts"
import { Exit } from "effect"
import { Atom } from "effect/reactivity"
import type { AnswerDraft } from "./answerDraft"
import { Backend, backendRuntime } from "./backend"
import { issueAskKey, needsYouDraftsAtom } from "./needsYou"
import { problemText, settledProblem } from "./problems"

const draftEditsAtom = Atom.family((_askKey: string) => Atom.make(0).pipe(Atom.keepAlive))

export const answerIssueFn = () =>
  backendRuntime.fn(({ issue, message }: { issue: NeedsYouIssue; message: string }) =>
    Backend.use((backend) =>
      backend.AnswerIssue({
        leadId: issue.lead.id,
        number: issue.number,
        askedAt: issue.since,
        messageId: crypto.randomUUID(),
        message,
      }),
    ),
  )

const answerIssueAtom = Atom.family((_askKey: string) => answerIssueFn())

const emptyDraft: AnswerDraft = { chosen: [], text: [] }

export function useIssueReply(issue: NeedsYouIssue) {
  const askKey = issueAskKey(issue)
  const atom = answerIssueAtom(askKey)
  const result = useAtomValue(atom)
  const send = useAtomSet(atom, { mode: "promiseExit" })
  const drafts = useAtomValue(needsYouDraftsAtom)
  const [, bump] = useAtom(draftEditsAtom(askKey))
  const problem = settledProblem(result)

  const update = (draft: AnswerDraft) => {
    drafts.set(askKey, draft)
    bump((n) => n + 1)
  }

  return {
    draft: drafts.get(askKey) ?? emptyDraft,
    update,
    sending: result.waiting,
    problem: problem === null ? null : problemText(problem),
    reply: async (message: string) => {
      const exit = await send({ issue, message })

      if (Exit.isSuccess(exit)) update(emptyDraft)
    },
  }
}
