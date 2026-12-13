import {
  StandingBackgrounded,
  StandingIdle,
  StandingSettled,
  StandingWaiting,
  StandingWorking,
  type Thread,
  type ThreadPullRequest,
  type ThreadStanding,
  type TurnEnd,
} from "@glass/contracts"
import { DateTime, Predicate } from "effect"

export interface ActivityFacts {
  readonly thread: Pick<Thread, "lead" | "forReview">
  readonly waiting: boolean
  readonly running: boolean
  readonly backgrounded: boolean
  readonly pullRequest: ThreadPullRequest["state"] | undefined
  readonly issueDoneAt: DateTime.Utc | undefined
  readonly keptGoing: DateTime.Utc | undefined
  readonly settledByHand: DateTime.Utc | undefined
}

export interface StandingFacts extends ActivityFacts {
  readonly lastEndUnseen: TurnEnd | undefined
}

const finishedOnItsOwnAt = ({ pullRequest, issueDoneAt }: ActivityFacts) => {
  if (pullRequest === undefined) return issueDoneAt

  return Predicate.isTagged(pullRequest, "Merged") ? pullRequest.mergedAt : undefined
}

const finishedAt = (facts: ActivityFacts) => {
  const onItsOwn = finishedOnItsOwnAt(facts)
  const byHand = facts.settledByHand

  if (onItsOwn === undefined || byHand === undefined) return onItsOwn ?? byHand

  return DateTime.max(onItsOwn, byHand)
}

const finishedSinceKeptGoing = (facts: ActivityFacts) => {
  if (facts.thread.lead !== null) return false

  const at = finishedAt(facts)

  return (
    at !== undefined &&
    (facts.keptGoing === undefined || DateTime.isGreaterThan(at, facts.keptGoing))
  )
}

const unseenOf = ({ thread, lastEndUnseen }: StandingFacts) =>
  lastEndUnseen === undefined ||
  thread.forReview ||
  Predicate.isTagged(lastEndUnseen.ending, "Stopped")
    ? null
    : lastEndUnseen

export const activityOf = (facts: ActivityFacts): ThreadStanding["_tag"] => {
  if (facts.waiting) return "Waiting"

  if (facts.running) return "Working"

  if (facts.backgrounded) return "Backgrounded"

  return finishedSinceKeptGoing(facts) ? "Settled" : "Idle"
}

const atRest = {
  Backgrounded: StandingBackgrounded,
  Idle: StandingIdle,
  Settled: StandingSettled,
}

export const standingOf = (facts: StandingFacts): ThreadStanding => {
  const activity = activityOf(facts)

  if (activity === "Waiting") return StandingWaiting.make({})

  if (activity === "Working") return StandingWorking.make({})

  return atRest[activity].make({ unseen: unseenOf(facts) })
}
