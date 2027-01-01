import type { PullRequestOpen, ThreadPullRequestState } from "@glass/contracts"
import { Match, Order } from "effect"
import { CircleDashed, GitPullRequestDraft } from "lucide-react"
import { pullRequestOpenLook, workingLook } from "./standing"
import {
  changesRequestedLabel,
  checksLabels,
  closedLabel,
  conflictsLabel,
  mergedLabel,
  type StatusLabel,
} from "./status"

const urgencies = { blocked: 0, running: 1, quiet: 2, ended: 3 }

export interface RankedStatus extends StatusLabel {
  readonly urgency: keyof typeof urgencies
}

export const byUrgency = Order.mapInput(
  Order.Number,
  ({ urgency }: RankedStatus) => urgencies[urgency],
)

export const openStatus = (
  { checks, isDraft, mergeConflict, changesRequested }: Omit<PullRequestOpen, "_tag" | "head">,
  threadIsWorking: boolean,
): RankedStatus => {
  if (mergeConflict === true) return { ...conflictsLabel, urgency: "blocked" }

  if (checks === "failing")
    return { ...checksLabels.failing, label: "Checks failing", urgency: "blocked" }

  if (changesRequested) return { ...changesRequestedLabel, urgency: "blocked" }

  if (isDraft)
    return {
      label: "Draft",
      icon: GitPullRequestDraft,
      tone: "text-muted-foreground",
      urgency: "quiet",
    }

  if (threadIsWorking) return { ...workingLook, label: "Thread still working", urgency: "running" }

  if (checks === "running")
    return { ...checksLabels.running, label: "Checks running", urgency: "running" }

  if (checks === "unavailable" && mergeConflict === null)
    return { ...checksLabels.unavailable, label: "Checks unavailable", urgency: "quiet" }

  if (mergeConflict === null)
    return {
      label: "Conflicts unknown",
      icon: CircleDashed,
      tone: "text-muted-foreground",
      urgency: "quiet",
    }

  return checks === "passing"
    ? { ...checksLabels.passing, label: "Checks passing", urgency: "quiet" }
    : { ...pullRequestOpenLook, label: "Open", urgency: "quiet" }
}

export const statusOf = (state: ThreadPullRequestState, threadIsWorking: boolean): RankedStatus =>
  Match.valueTags(state, {
    Open: (open) => openStatus(open, threadIsWorking),
    Merged: () => ({ ...mergedLabel, urgency: "ended" as const }),
    Closed: () => ({ ...closedLabel, urgency: "ended" as const }),
  })
