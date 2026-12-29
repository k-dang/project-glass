import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type IssueReason,
  type NeedsYouIssue,
  planAsked,
  type PlannedIssue,
  presentedPlanOf,
} from "@glass/contracts"
import { Option, Predicate } from "effect"
import { AsyncResult, type Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { needsYouItemsAtom } from "./needsYou"
import { threadsAtom, type TranscriptResult } from "./threadsArea"
import { madeByToolsAtom } from "./toolCalls"

export const useOpenPlan = () => {
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const show = useAtomSet(artifactViewAtom)

  return (reason: IssueReason) => {
    const threadId = planAsked(reason)?.threadId

    return threadId !== undefined && threads.some(({ id }) => id === threadId)
      ? () => show({ threadId, artifact: { kind: "plan" } })
      : null
  }
}

const plansCalledAtom = madeByToolsAtom(presentedPlanOf)

export interface PlanOfThread {
  readonly planned: PlannedIssue
  readonly asking: NeedsYouIssue | null
}

export const usePlanOf = (
  threadId: string,
  transcript: Atom.Atom<TranscriptResult>,
): PlanOfThread | null => {
  const items = useAtomValue(needsYouItemsAtom)
  const called = useAtomValue(plansCalledAtom(transcript))

  const [asked] = items.flatMap((item) => {
    if (!Predicate.isTagged(item, "Issue")) return []

    const presented = planAsked(item.reason)

    return presented?.threadId === threadId
      ? [{ asking: item, planned: { number: item.number, title: item.title, presented } }]
      : []
  })

  const planned = asked?.planned ?? called.at(-1)

  return planned === undefined ? null : { planned, asking: asked?.asking ?? null }
}
