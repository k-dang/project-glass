import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type IssueNeedsYou,
  type NeedsYouIssue,
  type NeedsYouItems,
  type PlannedIssue,
  presentedPlanOf,
  visualizationsIn,
} from "@glass/contracts"
import { Option, Predicate } from "effect"
import { AsyncResult, type Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { needsYouItemsAtom } from "./needsYou"
import { threadsAtom, type TranscriptResult } from "./threadsArea"
import { madeByToolsAtom } from "./toolCalls"

const hasMoreToSee = ({ decision: { figures = [] }, planDoc }: IssueNeedsYou) =>
  planDoc !== undefined || figures.length > 0

export const decisionTitle = (number: number, { planDoc }: IssueNeedsYou) =>
  planDoc === undefined ? `Decision for Issue ${number}` : `Plan for Issue ${number}`

export const useOpenDecision = () => {
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const show = useAtomSet(artifactViewAtom)

  return ({ number, reason }: NeedsYouIssue) => {
    if (!Predicate.isTagged(reason, "NeedsYou") || !hasMoreToSee(reason)) return null

    const { threadId } = reason

    return threads.some(({ id }) => id === threadId)
      ? () => show({ threadId, artifact: { kind: "decision", issue: number } })
      : null
  }
}

const plansCalledAtom = madeByToolsAtom(presentedPlanOf)

export interface DecisionOfThread extends PlannedIssue {
  readonly asking: NeedsYouIssue | null
}

const askingIn = (items: NeedsYouItems, threadId: string): ReadonlyArray<DecisionOfThread> =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "Issue") &&
    Predicate.isTagged(item.reason, "NeedsYou") &&
    item.reason.threadId === threadId &&
    hasMoreToSee(item.reason)
      ? [{ number: item.number, title: item.title, asked: item.reason, asking: item }]
      : [],
  )

export const useDecisionsOf = (
  threadId: string,
  transcript: Atom.Atom<TranscriptResult>,
): ReadonlyArray<DecisionOfThread> => {
  const asking = askingIn(useAtomValue(needsYouItemsAtom), threadId)
  const called = useAtomValue(plansCalledAtom(transcript)).at(-1)

  return called === undefined || asking.some(({ number }) => number === called.number)
    ? asking
    : [...asking, { ...called, asking: null }]
}

export const decisionShowing = (
  decisions: ReadonlyArray<DecisionOfThread>,
  visualization: string,
) =>
  decisions.find(
    ({ asked, asking }) =>
      asking !== null && visualizationsIn(asked.decision).includes(visualization),
  )

export const useDecisionShowing = (threadId: string | undefined, visualization: string) => {
  const items = useAtomValue(needsYouItemsAtom)

  return threadId === undefined
    ? undefined
    : decisionShowing(askingIn(items, threadId), visualization)
}
