import { TooltipHint } from "@/components/ui/tooltip"
import type {
  Approval,
  Check,
  CheckState,
  PullRequest,
  PullRequestState,
  Reviewer,
  ReviewerState,
} from "@glass/contracts"
import { cn } from "cn"
import {
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleDotDashed,
  CircleMinus,
  CircleX,
  GitCompareArrows,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  RotateCw,
  TriangleAlert,
  UserRoundCheck,
  Users,
} from "lucide-react"
import { type ReactNode, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import {
  changesRequestedLabel,
  closedLabel,
  conflictsLabel,
  mergedLabel,
  type StatusLabel,
} from "./status"
import { TurnOffAutoMerge } from "./TurnOffAutoMerge"

const approved: StatusLabel = { label: "Approved", icon: UserRoundCheck, tone: "text-added" }

const approvalSummaries: Record<Approval, StatusLabel> = {
  approved,
  "changes-requested": changesRequestedLabel,
  "review-required": { label: "Review required", icon: Users, tone: "text-modified" },
}

const reviewersSummary = (reviewers: ReadonlyArray<Reviewer>): StatusLabel => {
  const has = (state: ReviewerState) => reviewers.some((r) => r.state === state)

  if (has("changes-requested")) return changesRequestedLabel

  if (has("approved")) return approved

  if (has("requested")) return { label: "Review requested", icon: Users, tone: "text-modified" }

  return { label: "No reviews", icon: Users, tone: "text-muted-foreground" }
}

const checksSummary = (checks: ReadonlyArray<Check>): StatusLabel => {
  const count = (state: CheckState) => checks.filter((check) => check.state === state).length

  if (checks.length === 0)
    return { label: "No checks", icon: CircleDashed, tone: "text-muted-foreground" }

  if (count("failed") > 0) return { ...checkStates.failed, label: `${count("failed")} failing` }

  if (count("running") > 0) return { ...checkStates.running, label: `${count("running")} running` }

  return { ...checkStates.passed, label: "Checks passed" }
}

const reviewerStates: Record<ReviewerState, StatusLabel> = {
  approved,
  "changes-requested": changesRequestedLabel,
  requested: { label: "Awaiting review", icon: CircleDotDashed, tone: "text-modified" },
}

const checkStates: Record<CheckState, StatusLabel> = {
  failed: { label: "Failed", icon: CircleX, tone: "text-deleted" },
  running: { label: "Running", icon: CircleDotDashed, tone: "text-modified" },
  passed: { label: "Passed", icon: CircleCheck, tone: "text-added" },
  skipped: { label: "Skipped", icon: CircleMinus, tone: "text-muted-foreground" },
}

const checkOrder: ReadonlyArray<CheckState> = ["failed", "running", "passed", "skipped"]

const isOpen = (pullRequest: PullRequest) =>
  pullRequest.state === "open" || pullRequest.state === "draft"

export const closedAs = (pullRequest: PullRequest) =>
  pullRequest.state === "closed" || pullRequest.state === "merged" ? pullRequest.state : null

const states: Record<PullRequestState, StatusLabel & { readonly className: string }> = {
  open: {
    label: "Open",
    icon: GitPullRequest,
    tone: "text-added",
    className: "bg-added text-background",
  },
  draft: {
    label: "Draft",
    icon: GitPullRequestDraft,
    tone: "text-muted-foreground",
    className: "bg-muted-foreground text-background",
  },
  closed: { ...closedLabel, className: "bg-deleted text-background" },
  merged: { ...mergedLabel, className: "bg-viewed text-background" },
}

export const pullRequestStateTone = (pullRequest: PullRequest) => states[pullRequest.state].tone

export function PullRequestStateIcon(props: { pullRequest: PullRequest; className?: string }) {
  const { label, icon: Icon, className } = states[props.pullRequest.state]

  return (
    <span
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-full",
        className,
        props.className,
      )}
    >
      <Icon aria-label={label} className="size-3/5" />
    </span>
  )
}

export function ReloadPullRequest(props: {
  changed: boolean
  reloading: boolean
  disabled: boolean
  onReload: () => void
}) {
  const hint = props.changed
    ? "Changed on GitHub. Reload to see the latest revision."
    : "Reload the latest revision from GitHub"

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Reload"
      aria-description={hint}
      title={hint}
      onClick={props.onReload}
      disabled={props.disabled}
      className={cn(
        props.changed && "bg-modified/10 text-modified hover:bg-modified/20 hover:text-modified",
      )}
    >
      <RotateCw className={props.reloading ? "animate-spin" : undefined} aria-hidden />
    </Button>
  )
}

export function StatusChips(props: {
  pullRequest: PullRequest
  look?: Look
  onReload: () => void
}) {
  const { pullRequest, look = "chip" } = props

  return (
    <>
      <ReviewersChip pullRequest={pullRequest} look={look} />
      <ChecksChip pullRequest={pullRequest} look={look} />
      <ConflictsChip pullRequest={pullRequest} look={look} />
      {pullRequest.mergeUnderWay === "auto-merge" && (
        <AutoMergeChip
          key={pullRequest.id}
          pullRequest={pullRequest}
          look={look}
          onReload={props.onReload}
        />
      )}
      {pullRequest.mergeUnderWay === "merge-queue" && (
        <HintChip summary={inMergeQueue} look={look} />
      )}
    </>
  )
}

type Look = "chip" | "inline"

function ReviewersChip(props: { pullRequest: PullRequest; look: Look }) {
  const { approval, reviewers } = props.pullRequest

  return (
    <StatusChip
      summary={approval === null ? reviewersSummary(reviewers) : approvalSummaries[approval]}
      title="Reviewers"
      details={reviewers.length === 0 ? null : <ReviewerList reviewers={reviewers} />}
      look={props.look}
    />
  )
}

function ChecksChip(props: { pullRequest: PullRequest; look: Look }) {
  const checks = props.pullRequest.checks.toSorted(
    (a, b) => checkOrder.indexOf(a.state) - checkOrder.indexOf(b.state),
  )

  return (
    <StatusChip
      summary={checksSummary(checks)}
      title="Checks"
      details={checks.length === 0 ? null : <CheckList checks={checks} />}
      look={props.look}
    />
  )
}

const lookClasses: Record<Look, string> = {
  chip: "h-6 gap-1 rounded-full px-2 text-xs font-normal text-foreground max-md:px-1.5",
  inline: "h-6 gap-1 px-1 text-xs font-normal text-muted-foreground",
}

function Label(props: { look: Look; lasting?: boolean | undefined; children: string }) {
  return props.look === "inline" ? (
    <span
      className={cn(
        "@max-[22rem]:sr-only",
        !props.lasting && "group-data-merging/statuses:@max-[28rem]:sr-only",
      )}
    >
      {props.children}
    </span>
  ) : (
    props.children
  )
}

function StatusChip(props: {
  summary: StatusLabel
  title: string
  details: ReactNode | null
  look: Look
  offersAction?: boolean
}) {
  const { label, icon: Icon, tone } = props.summary

  if (props.details === null) return <HintChip summary={props.summary} look={props.look} />

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant={props.look === "chip" ? "outline" : "ghost"}
            size="xs"
            title={props.look === "inline" ? label : undefined}
            className={lookClasses[props.look]}
          />
        }
      >
        <Icon aria-hidden className={cn("size-3.5", tone)} />
        <Label look={props.look} lasting={props.offersAction}>
          {label}
        </Label>
        {(props.look === "chip" || props.offersAction) && (
          <ChevronDown aria-hidden className="size-3 text-muted-foreground" />
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-1 p-1.5">
        <PopoverTitle className="px-1.5 pt-1 text-xs text-muted-foreground">
          {props.title}
        </PopoverTitle>
        {props.details}
      </PopoverContent>
    </Popover>
  )
}

function StateIcon(props: { state: StatusLabel }) {
  const { label, icon: Icon, tone } = props.state

  return (
    <span className={cn("flex shrink-0 items-center gap-1 text-xs", tone)}>
      <Icon aria-hidden className="size-3.5" />
      {label}
    </span>
  )
}

function ReviewerList(props: { reviewers: ReadonlyArray<Reviewer> }) {
  return (
    <ul className="flex flex-col">
      {props.reviewers.map((reviewer) => (
        <li key={reviewer.name} className="flex items-center gap-2 rounded-md px-1.5 py-1">
          <span className="min-w-0 flex-1 truncate font-medium">{reviewer.name}</span>
          <StateIcon state={reviewerStates[reviewer.state]} />
        </li>
      ))}
    </ul>
  )
}

export function CheckList(props: { checks: ReadonlyArray<Check> }) {
  return (
    <ul className="flex max-h-80 flex-col overflow-y-auto">
      {props.checks.map((check, index) => {
        const { label, icon: Icon, tone } = checkStates[check.state]

        const row = (
          <>
            <Icon aria-label={label} className={cn("size-3.5 shrink-0", tone)} />
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{check.name}</span>
          </>
        )

        return (
          <li key={`${check.name}-${index}`}>
            {check.url === null ? (
              <div className="flex items-center gap-2 px-1.5 py-1">{row}</div>
            ) : (
              <a
                href={check.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                {row}
              </a>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const autoMergeOn: StatusLabel = { label: "Auto-merge on", icon: GitMerge, tone: "text-viewed" }

const inMergeQueue: HintedSummary = {
  label: "In merge queue",
  icon: GitMerge,
  tone: "text-viewed",
  title: "GitHub's merge queue merges this PR after its checks pass.",
}

function AutoMergeChip(props: { pullRequest: PullRequest; look: Look; onReload: () => void }) {
  const [turnedOff, setTurnedOff] = useState(false)

  if (turnedOff) return null

  return (
    <StatusChip
      summary={autoMergeOn}
      title="Auto-merge"
      details={
        <TurnOffAutoMerge
          pullRequest={props.pullRequest}
          onTurnedOff={() => {
            setTurnedOff(true)
            props.onReload()
          }}
        />
      }
      look={props.look}
      offersAction
    />
  )
}

interface HintedSummary extends StatusLabel {
  readonly title?: string
}

function HintChip(props: { summary: HintedSummary; look: Look }) {
  const { label, icon: Icon, tone, title } = props.summary

  const chip = (
    <span
      aria-label={label}
      className={cn("inline-flex items-center border border-transparent", lookClasses[props.look])}
    >
      <Icon aria-hidden className={cn("size-3.5", tone)} />
      <Label look={props.look}>{label}</Label>
    </span>
  )

  return title !== undefined || props.look === "inline" ? (
    <TooltipHint content={title ?? label}>{chip}</TooltipHint>
  ) : (
    chip
  )
}

function ConflictsChip(props: { pullRequest: PullRequest; look: Look }) {
  const { mergeable, baseBranch } = props.pullRequest

  if (!isOpen(props.pullRequest)) return null

  const summaries: Record<PullRequest["mergeable"], HintedSummary> = {
    mergeable: {
      label: "No conflicts",
      icon: GitCompareArrows,
      tone: "text-added",
    },
    behind: {
      label: `Behind ${baseBranch}`,
      icon: TriangleAlert,
      tone: "text-modified",
      title: `${baseBranch} has moved ahead. Update this branch on GitHub before it can merge.`,
    },
    conflicting: conflictsLabel,
    checking: {
      label: "Checking conflicts",
      icon: CircleDashed,
      tone: "text-muted-foreground",
      title: `GitHub is still checking for conflicts with ${baseBranch}`,
    },
  }

  return <HintChip summary={summaries[mergeable]} look={props.look} />
}
