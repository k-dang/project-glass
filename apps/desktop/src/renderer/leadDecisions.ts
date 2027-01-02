import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  decisionSummary,
  type LeadQuestion,
  type NeedsYouLeadQuestion,
  type NeedsYouItems,
  type PresentedPlan,
  presentedPlanOf,
  type Thread,
  visualizationsIn,
} from "@glass/contracts"
import { Predicate } from "effect"
import type { Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { isAboutNoThread, needsYouItemsAtom } from "./needsYou"
import type { TranscriptResult } from "./threadsArea"
import { madeByToolsAtom } from "./toolCalls"

const hasMoreToSee = ({ decision: { figures = [] }, planDoc }: LeadQuestion) =>
  planDoc !== undefined || figures.length > 0

export const decisionTitle = (name: string, { planDoc }: LeadQuestion) =>
  `${planDoc === undefined ? "Decision" : "Plan"}: ${name}`

const askerOf = ({ id, leadId, question }: NeedsYouLeadQuestion) =>
  question.planDoc === undefined ? leadId : id

export const decisionView = (item: NeedsYouLeadQuestion) => ({
  threadId: askerOf(item),
  artifact: { kind: "decision" as const, of: item.id },
})

export const useOpenDecision = () => {
  const show = useAtomSet(artifactViewAtom)

  return (item: NeedsYouLeadQuestion) => {
    if (!hasMoreToSee(item.question)) return null

    return () => show(decisionView(item))
  }
}

const plansCalledAtom = madeByToolsAtom(presentedPlanOf)

export interface DecisionOfThread extends PresentedPlan {
  readonly name: string
  readonly asking: NeedsYouLeadQuestion | null
}

const askingIn = (items: NeedsYouItems, threadId: string): ReadonlyArray<DecisionOfThread> =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "LeadQuestion") &&
    askerOf(item) === threadId &&
    hasMoreToSee(item.question)
      ? [
          {
            threadId: item.id,
            name: isAboutNoThread(item) ? decisionSummary(item.question.decision) : item.name,
            asked: item.question,
            asking: item,
          },
        ]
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
