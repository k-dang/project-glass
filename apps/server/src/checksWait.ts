import {
  ChecksWaitEndedEvent,
  type ChecksWaitSubject,
  type Checks,
  type PullRequestState,
} from "@glass/contracts"
import { DateTime } from "effect"
import type { LookedUpPullRequest } from "./github/queuedPullRequests"
import type { NewEvent } from "./EventLog"

export const observationOf = (found: LookedUpPullRequest) => ({
  state: found.state,
  head: found.revision.head,
  checks: found.summary.checks,
})

interface Observation {
  readonly state: PullRequestState
  readonly head: string
  readonly checks: Checks
}

export const checksWaitResult = (
  wait: ChecksWaitSubject,
  now: DateTime.Utc,
  observed?: Observation,
): ReadonlyArray<NewEvent> => {
  const ended = (outcome: typeof ChecksWaitEndedEvent.Type.outcome) => [
    {
      subject: wait.id,
      once: wait.id,
      event: ChecksWaitEndedEvent.make({
        pullRequest: wait.pullRequest,
        head: wait.head,
        outcome,
        observedHead: outcome === "deadline" ? null : (observed?.head ?? null),
      }),
    },
  ]

  if (DateTime.isGreaterThanOrEqualTo(now, wait.deadline)) return ended("deadline")

  if (!observed) return []

  if (observed.state === "merged" || observed.state === "closed") return ended(observed.state)

  if (observed.head !== wait.head) return ended("head_changed")

  if (observed.checks === "passing") return ended("passed")

  if (observed.checks === "failing") return ended("failed")

  return []
}
