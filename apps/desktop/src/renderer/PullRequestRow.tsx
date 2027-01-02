import type { PullRequestRef, PullRequestState, PullRequestSummary } from "@glass/contracts"
import { cn } from "cn"
import { DateTime } from "effect"
import { History } from "lucide-react"
import { type ReactNode, useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger, TooltipHint } from "@/components/ui/tooltip"
import { type Problem, problemText } from "./problems"
import { checksLabels, finishedStates } from "./status"
import { usePreloadOnHover } from "./preloadPullRequest"
import { ago } from "./age"

export function NotRefreshed(props: { problem: Problem; showLabel?: boolean }) {
  const reason = problemText(props.problem)

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={`Not refreshed: ${reason}`}
            className="flex shrink-0 items-center gap-1.5"
          />
        }
      >
        <History className="size-3.5 text-modified" aria-hidden />
        <span className={props.showLabel ? undefined : "sr-only"}>Not refreshed</span>
        <span className="sr-only">: {reason}</span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  )
}

export const columnsWithRepository =
  "grid-cols-[0_1rem_minmax(0,1fr)_fit-content(9rem)_3.5rem_7rem_2rem_0]"

export const columns = "grid-cols-[0_1rem_minmax(0,1fr)_3.5rem_7rem_2rem_0]"

export const reviewQueueColumns =
  "grid-cols-[0_auto_minmax(0,1fr)_fit-content(9rem)_3.5rem_7rem_2rem_0]"

export const subgridRow = "col-span-full grid grid-cols-subgrid"

export const repositoryLabeller = (
  repositories: ReadonlyArray<{ owner: string; repo: string }>,
) => {
  const distinct = new Set(repositories.map(({ owner, repo }) => `${owner}/${repo}`.toLowerCase()))
  const sharingName = Map.groupBy(distinct, (key) => key.split("/")[1])

  return ({ owner, repo }: PullRequestRef) =>
    (sharingName.get(repo.toLowerCase())?.length ?? 0) > 1 ? `${owner}/${repo}` : repo
}

export function PullRequestRow(props: {
  pullRequest: PullRequestSummary
  state?: PullRequestState
  dimmed: boolean
  marker?: ReactNode
  afterStatus?: ReactNode
  notRefreshed?: Problem | undefined
  now: Date
  repository?: string
  onOpen: (pullRequest: PullRequestRef) => void
}) {
  const { pullRequest } = props
  const [statusHintOpen, setStatusHintOpen] = useState(false)
  const preloadOnHover = usePreloadOnHover(pullRequest.ref)

  const { owner, repo, number } = pullRequest.ref

  const updated = DateTime.toDateUtc(pullRequest.updatedAt)

  const checks = checksLabels[pullRequest.checks]
  const finished = finishedStates[props.state ?? "open"]
  const status = finished ?? checks
  const label = finished?.label ?? `Checks ${checks.label}`

  const StatusIcon = status.icon

  return (
    <Button
      type="button"
      variant="ghost"
      {...preloadOnHover}
      onClick={() => props.onOpen(pullRequest.ref)}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setStatusHintOpen(true)
      }}
      onBlur={() => setStatusHintOpen(false)}
      className={cn(
        subgridRow,
        "h-9 gap-2.5 px-0 text-left motion-safe:active:not-focus-visible:scale-100 font-normal hover:bg-muted/50 active:bg-muted",
      )}
    >
      {props.marker}
      <span className="col-start-2 flex items-center gap-1.5">
        <Tooltip open={statusHintOpen} onOpenChange={setStatusHintOpen}>
          <TooltipTrigger render={<span aria-hidden />}>
            <StatusIcon className={cn("size-4", status.tone)} />
          </TooltipTrigger>
          <TooltipContent>
            {finished?.label ?? `Checks ${checks.label.toLowerCase()}`}
          </TooltipContent>
        </Tooltip>
        {props.afterStatus}
      </span>
      <span className="flex min-w-0 items-center gap-2.5 overflow-hidden">
        <span className={cn("min-w-0 truncate font-medium", props.dimmed && "opacity-55")}>
          {pullRequest.title}
        </span>
        {props.notRefreshed !== undefined && <NotRefreshed problem={props.notRefreshed} />}
        {pullRequest.isDraft && (
          <Badge
            variant="outline"
            className="h-auto rounded border-dashed border-muted-foreground px-1.5 py-0 text-muted-foreground"
          >
            Draft PR
          </Badge>
        )}
      </span>
      {props.repository !== undefined && (
        <TooltipHint type="label" content={`${owner}/${repo}`}>
          <span className="truncate text-xs text-foreground/70">{props.repository}</span>
        </TooltipHint>
      )}
      <span className="text-right text-xs text-muted-foreground tabular-nums">#{number}</span>
      <TooltipHint type="label" content={pullRequest.author}>
        <span className="truncate text-xs text-muted-foreground">{pullRequest.author}</span>
      </TooltipHint>
      <TooltipHint type="label" content={`Updated ${updated.toLocaleString()}`}>
        <time
          dateTime={updated.toISOString()}
          className="text-right text-xs text-muted-foreground tabular-nums"
        >
          {ago(updated, props.now)}
        </time>
      </TooltipHint>
      <span className="sr-only">{label}</span>
    </Button>
  )
}
