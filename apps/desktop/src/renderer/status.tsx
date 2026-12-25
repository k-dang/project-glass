import type { Checks, PullRequestState, TurnEnding } from "@glass/contracts"
import { cn } from "cn"
import {
  CircleCheck,
  CircleDashed,
  CircleDotDashed,
  CircleStop,
  CircleX,
  FileDiff,
  GitMerge,
  GitPullRequestClosed,
  type LucideIcon,
  TriangleAlert,
} from "lucide-react"

export interface StatusLabel {
  readonly label: string
  readonly icon: LucideIcon
  readonly tone: string
}

export const checksLabels: Record<Checks, StatusLabel> = {
  passing: { label: "Passing", icon: CircleCheck, tone: "text-added" },
  failing: { label: "Failing", icon: CircleX, tone: "text-deleted" },
  running: { label: "Running", icon: CircleDotDashed, tone: "text-modified" },
  unavailable: { label: "Unavailable", icon: CircleDashed, tone: "text-muted-foreground/60" },
}

export const changesRequestedLabel: StatusLabel = {
  label: "Changes requested",
  icon: FileDiff,
  tone: "text-deleted",
}

export const conflictsLabel: StatusLabel = {
  label: "Conflicts",
  icon: TriangleAlert,
  tone: "text-deleted",
}

export const mergedLabel: StatusLabel = {
  label: "Merged",
  icon: GitMerge,
  tone: "text-viewed",
}

export const closedLabel: StatusLabel = {
  label: "Closed",
  icon: GitPullRequestClosed,
  tone: "text-deleted",
}

export const finishedStates: Partial<Record<PullRequestState, StatusLabel>> = {
  merged: mergedLabel,
  closed: closedLabel,
}

export const turnEndingLooks: Record<TurnEnding["_tag"], StatusLabel> = {
  Done: { label: "Finished", icon: CircleCheck, tone: "text-added" },
  Failed: { label: "Failed", icon: CircleX, tone: "text-deleted" },
  CutOff: { label: "Cut off", icon: CircleX, tone: "text-deleted" },
  Stopped: { label: "Stopped", icon: CircleStop, tone: "text-muted-foreground" },
  Interrupted: { label: "Interrupted", icon: CircleStop, tone: "text-muted-foreground" },
}

export function StatusIcon(props: { status: StatusLabel; className: string }) {
  const { icon: Icon, tone } = props.status

  return <Icon aria-hidden className={cn(props.className, tone)} />
}
