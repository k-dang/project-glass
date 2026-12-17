import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { InboxMergeAsk } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { inboxStatusAtom, refreshStatusAtom } from "./liveStatus"
import { MergeButton, MergePullRequest } from "./MergePullRequest"
import { MergeUnderWayChip } from "./PullRequestStatus"

export function InboxMerge({ merge, onFailed }: { merge: InboxMergeAsk; onFailed: () => void }) {
  const { pullRequestId, revision } = merge
  const result = useAtomValue(inboxStatusAtom(pullRequestId))
  const latest = Option.getOrNull(AsyncResult.value(result))?.status ?? null
  const refresh = useAtomSet(refreshStatusAtom)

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
      onReload={(reason) => {
        if (reason === "stale") refresh(pullRequestId)
      }}
      onFailed={onFailed}
    />
  )
}
