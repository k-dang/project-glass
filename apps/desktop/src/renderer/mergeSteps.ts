import { useAtomValue } from "@effect/atom-react"
import {
  type InboxItem,
  IssueNeedsYou,
  type MergeAction,
  type PullRequestRef,
  type Revision,
} from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"

export const MERGED_SHOWN_FOR = 1_000

type MergeStep = "sending" | "merged" | "shown"

export const mergeStepsAtom = Atom.make<ReadonlyMap<string, MergeStep>>(new Map()).pipe(
  Atom.keepAlive,
)

const withStep =
  (pullRequestId: string, step: MergeStep | null) => (steps: ReadonlyMap<string, MergeStep>) => {
    const next = new Map(steps)

    if (step === null) next.delete(pullRequestId)
    else next.set(pullRequestId, step)

    return next
  }

interface MergeRequest {
  readonly pullRequest: PullRequestRef
  readonly revision: Revision
  readonly action: MergeAction
}

export const mergeAtom = Atom.family((pullRequestId: string) =>
  backendRuntime
    .fn((request: MergeRequest, get) => {
      const enter = (step: MergeStep | null) =>
        Effect.sync(() => get.registry.update(mergeStepsAtom, withStep(pullRequestId, step)))

      return Effect.gen(function* () {
        yield* enter("sending")
        yield* Backend.use((backend) => backend.MergePullRequest({ pullRequestId, ...request }))

        if (Predicate.isTagged(request.action, "Merge")) {
          yield* enter("merged")
          yield* Effect.sleep(MERGED_SHOWN_FOR).pipe(
            Effect.andThen(enter("shown")),
            Effect.forkScoped,
          )
        } else yield* enter(null)
      }).pipe(Effect.onError(() => enter(null)))
    })
    .pipe(Atom.keepAlive),
)

export const isMerged = (step: MergeStep | undefined) => step === "merged" || step === "shown"

export const useMergeStep = (pullRequestId: string | undefined) => {
  const steps = useAtomValue(mergeStepsAtom)

  return pullRequestId === undefined ? undefined : steps.get(pullRequestId)
}

export const staysWhileMerging = (steps: ReadonlyMap<string, MergeStep>, item: InboxItem) => {
  if (!Predicate.isTagged(item, "Issue") || item.merge === null) return false

  const step = steps.get(item.merge.pullRequestId)

  return step === "sending" || step === "merged"
}

export const sayingMerged = (steps: ReadonlyMap<string, MergeStep>, item: InboxItem): InboxItem =>
  Predicate.isTagged(item, "Issue") &&
  Predicate.isTagged(item.reason, "NeedsYou") &&
  item.merge !== null &&
  isMerged(steps.get(item.merge.pullRequestId))
    ? {
        ...item,
        reason: IssueNeedsYou.make({
          ...item.reason,
          what: `Merged #${item.merge.pullRequest.ref.number}`,
        }),
      }
    : item
