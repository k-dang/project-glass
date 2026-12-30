import {
  awaitedBy,
  decisionSummary,
  type Issue,
  NeedsYouIssue,
  NeedsYouThread,
} from "@glass/contracts"
import { Match, Option, Predicate, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { localStorageBooleanAtom } from "./localStorageBooleanAtom"
import { needsYouItemsAtom } from "./needsYou"
import { selectedKeyAtom } from "./selectedKey"
import { leadIssuesAtom, threadsAtom } from "./threadsArea"

export const minimisedKey = (leadId: string) => `glass.leadRequestsMinimised.${leadId}`

export const minimisedAtom = Atom.family((leadId: string) =>
  localStorageBooleanAtom(minimisedKey(leadId)),
)

export const leadRequestsAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const items = get(needsYouItemsAtom)

    const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])

    const requests = items
      .filter(Schema.is(NeedsYouThread))
      .flatMap(({ thread, requests: parts }) => {
        const { sideChat } = thread
        const started = sideChat === null ? thread : threads.find(({ id }) => id === sideChat.of)

        if (started?.startedBy !== leadId) return []

        return parts.map((part) => ({
          key: `request-${thread.id}-${part.requestId}`,
          thread,
          started,
          part,
        }))
      })

    const asked = items
      .filter(Schema.is(NeedsYouIssue))
      .filter(({ lead }) => lead.id === leadId)
      .map((issue) => ({ key: `issue-${issue.number}`, issue }))

    const needing = asked.filter(({ issue }) => Predicate.isTagged(issue.reason, "NeedsYou"))
    const stalled = asked.filter(({ issue }) => Predicate.isTagged(issue.reason, "Stalled"))
    const issues = [...needing, ...stalled]

    return {
      requests,
      issues,
      needing,
      stalled,
      asks: [...requests, ...issues],
      waiting: requests.length + needing.length,
    }
  }),
)

export const dockedRequestsAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const found = get(leadRequestsAtom(leadId))
    const { open, shown } = get(artifactViewAtom)

    if (!open || shown?.threadId !== leadId || shown.artifact.kind !== "decision") return found

    const { issue: inView } = shown.artifact
    const issues = found.issues.filter(({ issue }) => issue.number !== inView)

    const needing = issues.filter(({ issue }) => Predicate.isTagged(issue.reason, "NeedsYou"))

    return {
      requests: found.requests,
      issues,
      asks: [...found.requests, ...issues],
      waiting: found.requests.length + needing.length,
    }
  }),
)

export const selectedRequestAtom = Atom.family((leadId: string) =>
  selectedKeyAtom(Atom.map(leadRequestsAtom(leadId), ({ asks }) => asks.map(({ key }) => key))),
)

export const hasLeadRequestsAtom = Atom.family((leadId: string) =>
  Atom.map(dockedRequestsAtom(leadId), ({ asks }) => asks.length > 0),
)

export type IssueGroup = "Needs you" | "Stalled" | "In progress" | "Done"

export interface GroupedIssue {
  readonly issue: Issue
  readonly group: IssueGroup
  readonly ask: string | null
  readonly awaited?: Issue | undefined
}

export const groupedIssuesAtom = Atom.family((leadId: string) =>
  Atom.make((get): ReadonlyArray<GroupedIssue> => {
    const { requests, needing, stalled } = get(leadRequestsAtom(leadId))

    const isIn = (asked: typeof needing, { number }: Issue) =>
      asked.some(({ issue }) => issue.number === number)

    const progressAsk = (number: number) => {
      const asking = new Set(
        requests.flatMap(({ started }) => (started.issue === number ? [started.id] : [])),
      ).size

      if (asking === 0) return null

      return asking === 1 ? "1 Thread asks" : `${asking} Threads ask`
    }

    const issues = get(leadIssuesAtom(leadId))

    return issues.map((issue) =>
      Match.valueTags(issue.standing, {
        NeedsYou: ({ decision }): GroupedIssue =>
          isIn(needing, issue)
            ? { issue, group: "Needs you", ask: decisionSummary(decision) }
            : { issue, group: "In progress", ask: null },
        InProgress: (): GroupedIssue => {
          if (isIn(stalled, issue)) return { issue, group: "Stalled", ask: null }

          const ask = progressAsk(issue.number)

          return ask === null
            ? { issue, group: "In progress", ask, awaited: awaitedBy(issue, issues) }
            : { issue, group: "Needs you", ask }
        },
        Done: (): GroupedIssue => ({ issue, group: "Done", ask: null }),
      }),
    )
  }),
)
