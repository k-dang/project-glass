import { InboxIssue, InboxThread, type InboxItems, Issue, IssueInProgress } from "@glass/contracts"
import { Option, Predicate, Schema } from "effect"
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
