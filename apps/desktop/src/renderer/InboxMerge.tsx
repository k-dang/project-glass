import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { InboxMergeAsk } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import { MergeButton, MergePullRequest } from "./MergePullRequest"
import { MergeUnderWayChip } from "./PullRequestStatus"
import { watched } from "./watched"

const statusAtom = Atom.family((pullRequestId: string) =>
  watched(
    backendRuntime
      .atom(Backend.use((backend) => backend.GetPullRequestStatus({ pullRequestId })))
      .pipe(Atom.setIdleTTL("1 minute")),
  ),
)

export function InboxMerge({ merge, onFailed }: { merge: InboxMergeAsk; onFailed: () => void }) {
  const { pullRequestId, revision } = merge
  const status = statusAtom(pullRequestId)
  const result = useAtomValue(status)
  const latest = Option.getOrNull(AsyncResult.value(result))
  const reload = useAtomRefresh(status)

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
      onFailed={onFailed}
    />
  )
}
