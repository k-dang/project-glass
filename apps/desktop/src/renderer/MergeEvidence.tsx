import { useAtomValue } from "@effect/atom-react"
import type { Check, InboxMergeAsk } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { inboxStatusAtom } from "./liveStatus"
import { CheckList, ChecksStatusChip, sortedChecks } from "./PullRequestStatus"
import { MergeAskReportChip } from "./Report"

const useMergeAskChecks = (merge: InboxMergeAsk): ReadonlyArray<Check> | null =>
  Option.getOrNull(AsyncResult.value(useAtomValue(inboxStatusAtom(merge.pullRequestId))))?.status
    ?.checks ?? null

export function MergeAskChecks(props: { merge: InboxMergeAsk }) {
  const checks = useMergeAskChecks(props.merge)

  if (checks === null || checks.length === 0) return null

  return (
    <section aria-label="Checks that ran" className="flex flex-col gap-1 border-t pt-3">
      <h3 className="text-xs text-muted-foreground">Checks that ran ({checks.length})</h3>
      <CheckList checks={sortedChecks(checks)} />
    </section>
  )
}

export function MergeAskEvidence(props: { merge: InboxMergeAsk }) {
  const { merge } = props
  const checks = useMergeAskChecks(merge)

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {checks !== null && <ChecksStatusChip checks={checks} look="chip" />}
      {merge.threadId !== null && (
        <MergeAskReportChip threadId={merge.threadId} mergeHead={merge.revision.head} />
      )}
    </div>
  )
}
