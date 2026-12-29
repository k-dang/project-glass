import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  emptyTranscript,
  type IssueReason,
  type NeedsYouIssue,
  planAsked,
  type PlannedIssue,
  presentedPlanOf,
} from "@glass/contracts"
import { Equal, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactViewAtom } from "./artifactView"
import { needsYouItemsAtom } from "./needsYou"
import { threadsAtom, type TranscriptResult } from "./threadsArea"
import { toolCallsOf } from "./toolCalls"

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

const plansCalledAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): ReadonlyArray<PlannedIssue> =>
    Option.getOrElse(AsyncResult.value(result), () => emptyTranscript).turns.flatMap(({ parts }) =>
      toolCallsOf(parts).flatMap((call) => {
        const planned = presentedPlanOf(call)

        return planned === null ? [] : [planned]
      }),
    ),
  ).pipe(Atom.withEquality(Equal.equals)),
)

interface PlanOfThread {
  readonly planned: PlannedIssue
  readonly earlier: PlannedIssue | undefined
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

  if (planned === undefined) return null

  const { epochMilliseconds } = planned.presented.presentedAt

  return {
    planned,
    earlier: called.findLast(
      ({ presented }) => presented.presentedAt.epochMilliseconds < epochMilliseconds,
    ),
    asking: asked?.asking ?? null,
  }
}
