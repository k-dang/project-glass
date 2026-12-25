import { InboxIssue, InboxThread, type InboxItems, type Issue } from "@glass/contracts"
import { Match, Option, Predicate, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { watchedInboxAtom } from "./inboxArea"
import { inboxItemKey } from "./inboxItem"
import { localStorageBooleanAtom } from "./localStorageBooleanAtom"
import { waitingRequests } from "./standing"
import { leadIssuesAtom } from "./threadsArea"

export const pickedRequestAtom = Atom.family((_leadId: string) =>
  Atom.make<string | null>(null).pipe(Atom.keepAlive),
)

export const minimisedKey = (leadId: string) => `glass.leadRequestsMinimised.${leadId}`

export const minimisedAtom = Atom.family((leadId: string) =>
  localStorageBooleanAtom(minimisedKey(leadId)),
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
          conversation: inboxItemKey(item),
          thread: item.thread,
          part,
        })),
      )

    const asked = inbox
      .filter(Schema.is(InboxIssue))
      .filter(({ lead }) => lead.id === leadId)
      .map((issue) => ({
        key: `issue-${issue.number}`,
        conversation: inboxItemKey(issue),
        issue,
      }))

    const needing = asked.filter(({ issue }) => Predicate.isTagged(issue.reason, "NeedsYou"))
    const stalled = asked.filter(({ issue }) => Predicate.isTagged(issue.reason, "Stalled"))
    const issues = [...needing, ...stalled]

    return {
      requests,
      issues,
      stalled,
      asks: [...requests, ...issues],
      waiting: requests.length + needing.length,
    }
  }),
)

export type IssueGroup = "Needs you" | "Stalled" | "In progress" | "Done"

export interface GroupedIssue {
  readonly issue: Issue
  readonly group: IssueGroup
  readonly ask: string | null
}

export const groupedIssuesAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<GroupedIssue> => {
    const { requests, stalled } = get(leadRequestsAtom(leadId))

    const progressAsk = (number: number) => {
      const asking = new Set(
        requests.flatMap(({ thread }) => (thread.issue === number ? [thread.id] : [])),
      ).size

      if (asking === 0) return null

      return asking === 1 ? "1 Thread asks" : `${asking} Threads ask`
    }

    return get(leadIssuesAtom(leadId)).map((issue) =>
      Match.valueTags(issue.standing, {
        NeedsYou: ({ what }): GroupedIssue => ({ issue, group: "Needs you", ask: what }),
        InProgress: (): GroupedIssue => {
          if (stalled.some((asked) => asked.issue.number === issue.number))
            return { issue, group: "Stalled", ask: null }

          const ask = progressAsk(issue.number)

          return { issue, group: ask === null ? "In progress" : "Needs you", ask }
        },
        Done: (): GroupedIssue => ({ issue, group: "Done", ask: null }),
      }),
    )
  }),
)
