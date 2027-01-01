import { referenceKey, type ThreadPullRequest, type ThreadPullRequestState } from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, Order, Predicate } from "effect"
import { ChevronDown } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { leadRow } from "./Leads"
import { PullRequestLine } from "./PullRequestLine"
import { byUrgency, statusOf } from "./pullRequestUrgency"
import { StatusIcon } from "./status"
import { FoldedPullRequests, ThreadPullRequestLink } from "./ThreadPullRequest"

const statusInThread = (state: ThreadPullRequestState) => {
  const passesWithConflictsMaybeUnknown =
    Predicate.isTagged(state, "Open") && state.checks === "passing"

  return statusOf(
    passesWithConflictsMaybeUnknown
      ? { ...state, mergeConflict: state.mergeConflict ?? false }
      : state,
    false,
  )
}

const mostUrgent = (pullRequests: Arr.NonEmptyReadonlyArray<ThreadPullRequest>) =>
  Arr.min(
    Arr.map(Arr.reverse(pullRequests), ({ ref, state }) => ({
      ref,
      status: statusInThread(state),
    })),
    Order.mapInput(byUrgency, ({ status }) => status),
  )

export function ThreadPullRequests(props: { pullRequests: ReadonlyArray<ThreadPullRequest> }) {
  const { pullRequests } = props

  if (!Arr.isReadonlyArrayNonEmpty(pullRequests)) return null

  return pullRequests.length === 1 ? (
    <ThreadPullRequestLink pullRequest={pullRequests[0]} />
  ) : (
    <PullRequestsMenu pullRequests={pullRequests} />
  )
}

const lineWith = (onPick: () => void) =>
  function line({ ref, url, title, state }: ThreadPullRequest) {
    const status = statusInThread(state)

    return (
      <PullRequestLine
        key={referenceKey(ref)}
        href={url}
        pullRequest={ref}
        title={title}
        status={status}
        name={`#${ref.number}`}
        tone={status.urgency === "blocked" ? status.tone : undefined}
        onClick={onPick}
      />
    )
  }

function PullRequestsMenu(props: { pullRequests: Arr.NonEmptyReadonlyArray<ThreadPullRequest> }) {
  const { pullRequests } = props
  const [open, setOpen] = useState(false)
  const { ref, status } = mostUrgent(pullRequests)
  const count = `${pullRequests.length} PRs`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${count}, #${ref.number} ${status.label.toLowerCase()}`}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 gap-1.5 tabular-nums aria-expanded:bg-muted"
          />
        }
      >
        <StatusIcon status={status} className="size-3.5" />
        {count}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Pull requests"
        className="max-h-(--available-height) w-80 max-w-(--available-width) gap-0 overflow-y-auto p-1"
      >
        <FoldedPullRequests
          pullRequests={pullRequests}
          row={lineWith(() => setOpen(false))}
          toggleClassName={cn(leadRow, "text-xs [&_svg]:size-3.5")}
        />
      </PopoverContent>
    </Popover>
  )
}
