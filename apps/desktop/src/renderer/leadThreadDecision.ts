import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type LeadThreadNeedsYou,
  type NeedsYouLeadThread,
  type NeedsYouItems,
  type PresentedPlan,
  presentedPlanOf,
  type Thread,
  visualizationsIn,
} from "@glass/contracts"
import { Predicate } from "effect"
import type { Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { needsYouItemsAtom } from "./needsYou"
import type { TranscriptResult } from "./threadsArea"
import { madeByToolsAtom } from "./toolCalls"

const hasMoreToSee = ({ decision: { figures = [] }, planDoc }: LeadThreadNeedsYou) =>
  planDoc !== undefined || figures.length > 0

export const decisionTitle = (name: string, { planDoc }: LeadThreadNeedsYou) =>
  `${planDoc === undefined ? "Decision" : "Plan"}: ${name}`

const askerOf = ({ id, lead }: NeedsYouLeadThread, { planDoc }: LeadThreadNeedsYou) =>
  planDoc === undefined ? lead.id : id

export const useOpenDecision = () => {
  const show = useAtomSet(artifactViewAtom)

  return (item: NeedsYouLeadThread) => {
    const { id, reason } = item

    if (!Predicate.isTagged(reason, "NeedsYou") || !hasMoreToSee(reason)) return null

    return () => show({ threadId: askerOf(item, reason), artifact: { kind: "decision", of: id } })
  }
}

const plansCalledAtom = madeByToolsAtom(presentedPlanOf)

export interface DecisionOfThread extends PresentedPlan {
  readonly name: string
  readonly asking: NeedsYouLeadThread | null
}

const askingIn = (items: NeedsYouItems, threadId: string): ReadonlyArray<DecisionOfThread> =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "LeadThread") &&
    Predicate.isTagged(item.reason, "NeedsYou") &&
    askerOf(item, item.reason) === threadId &&
    hasMoreToSee(item.reason)
      ? [{ threadId: item.id, name: item.name, asked: item.reason, asking: item }]
      : [],
  )

export const useDecisionsOf = (
  { id, name }: Thread,
  transcript: Atom.Atom<TranscriptResult>,
): ReadonlyArray<DecisionOfThread> => {
  const asking = askingIn(useAtomValue(needsYouItemsAtom), id)
  const called = useAtomValue(plansCalledAtom(transcript)).at(-1)

  return called === undefined || asking.some((one) => one.threadId === called.threadId)
    ? asking
    : [...asking, { ...called, name, asking: null }]
}

export const useDecisionShowing = (threadId: string | undefined, visualization: string) => {
  const items = useAtomValue(needsYouItemsAtom)

  return threadId === undefined
    ? undefined
    : askingIn(items, threadId).find(({ asked }) =>
        visualizationsIn(asked.decision).includes(visualization),
      )
}
