import { InboxIssue, InboxThread, type InboxItems, Issue, IssueInProgress } from "@glass/contracts"
import { Match, Option, Predicate, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { watchedInboxAtom } from "./inboxArea"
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
  }),
)

export const shownIssuesAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<Issue> => {
    const issues = get(leadIssuesAtom(leadId))
    const inbox = AsyncResult.value(get(watchedInboxAtom))

    if (Option.isNone(inbox)) return issues

    const listed = new Set(
      inbox.value
        .filter(Schema.is(InboxIssue))
        .flatMap(({ lead, number }) => (lead.id === leadId ? [number] : [])),
    )

    return issues.map((issue) => {
      const { number, standing } = issue

      const mergeHidden =
        Predicate.isTagged(standing, "NeedsYou") &&
        standing.merge !== undefined &&
        !listed.has(number)

      return mergeHidden
        ? // oxlint-disable-next-line typescript/no-misused-spread -- The fields go straight back into Issue.
          Issue.make({ ...issue, standing: IssueInProgress.make({}) })
        : issue
    })
  }),
)

export const askOf = ({ reason }: InboxIssue) => {
  if (Predicate.isTagged(reason, "NeedsYou")) return reason.what

  return reason.review?.closed ? "PR closed without merging" : "Review ended without a decision"
}

export type IssueGroup = "Needs you" | "In progress" | "Done"

export interface GroupedIssue {
  readonly issue: Issue
  readonly group: IssueGroup
  readonly ask: string | null
}

export const groupedIssuesAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<GroupedIssue> => {
    const { requests, issues: asked } = get(leadRequestsAtom(leadId))

    const progressAsk = (number: number) => {
      const stalled = asked.find(({ issue }) => issue.number === number)

      if (stalled !== undefined) return askOf(stalled.issue)

      const asking = new Set(
        requests.flatMap(({ thread }) => (thread.issue === number ? [thread.id] : [])),
      ).size

      if (asking === 0) return null

      return asking === 1 ? "1 Thread asks" : `${asking} Threads ask`
    }

    return get(shownIssuesAtom(leadId)).map((issue) =>
      Match.valueTags(issue.standing, {
        NeedsYou: ({ what }): GroupedIssue => ({ issue, group: "Needs you", ask: what }),
        InProgress: (): GroupedIssue => {
          const ask = progressAsk(issue.number)

          return { issue, group: ask === null ? "In progress" : "Needs you", ask }
        },
        Done: (): GroupedIssue => ({ issue, group: "Done", ask: null }),
      }),
    )
  }),
)
