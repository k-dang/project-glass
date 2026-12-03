import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { PullRequestMerge, PullRequestRef } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"
import { MergePullRequest } from "./MergePullRequest"
import { watched } from "./watched"

const statusAtom = Atom.family((pullRequestId: string) =>
  watched(
    backendRuntime.atom(Backend.use((backend) => backend.GetPullRequestStatus({ pullRequestId }))),
  ),
)

export function InboxMerge(props: { merge: PullRequestMerge; pullRequest: PullRequestRef }) {
  const { pullRequestId, revision } = props.merge
  const status = statusAtom(pullRequestId)
  const latest = Option.getOrNull(AsyncResult.value(useAtomValue(status)))
  const reload = useAtomRefresh(status)

  if (latest === null) return null

  return (
    <MergePullRequest
      pullRequest={{ id: pullRequestId, ref: props.pullRequest, mergeAction: latest.mergeAction }}
      revision={revision}
      onReload={reload}
    />
  )
}
