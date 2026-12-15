import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { InboxMergeAsk } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import { MergeButton, MergePullRequest } from "./MergePullRequest"
import { isMerged, useMergeStep } from "./mergeSteps"
import { MergeUnderWayChip } from "./PullRequestStatus"
import { mergedLabel, StatusIcon } from "./status"
import { watched } from "./watched"

const statusAtom = Atom.family((pullRequestId: string) =>
  watched(
    backendRuntime.atom(Backend.use((backend) => backend.GetPullRequestStatus({ pullRequestId }))),
  ),
)

export function InboxMerge({ merge }: { merge: InboxMergeAsk }) {
  const { pullRequestId, revision } = merge
  const status = statusAtom(pullRequestId)
  const result = useAtomValue(status)
  const latest = Option.getOrNull(AsyncResult.value(result))
  const reload = useAtomRefresh(status)

  if (isMerged(useMergeStep(pullRequestId)))
    return (
      <span className="inline-flex h-8 items-center gap-1.5 text-sm font-medium">
        <StatusIcon status={mergedLabel} className="size-4" />
        {mergedLabel.label}
      </span>
    )

  if (latest === null)
    return AsyncResult.isInitial(result) ? <MergeButton disabled>Merge</MergeButton> : null

  if (latest.mergeUnderWay !== null) return <MergeUnderWayChip underWay={latest.mergeUnderWay} />

  return (
    <MergePullRequest
      pullRequest={{
        id: pullRequestId,
        ref: merge.pullRequest.ref,
        mergeAction: latest.mergeAction,
      }}
      revision={revision}
      onReload={reload}
    />
  )
}
