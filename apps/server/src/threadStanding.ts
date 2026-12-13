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

export interface SettlementFacts {
  readonly thread: Pick<Thread, "lead" | "forReview">
  readonly waiting: boolean
  readonly running: boolean
  readonly backgrounded: boolean
  readonly pullRequest: ThreadPullRequest["state"] | undefined
  readonly issueDoneAt: DateTime.Utc | undefined
  readonly keptGoing: DateTime.Utc | undefined
  readonly settledByHand: DateTime.Utc | undefined
}

export interface StandingFacts extends SettlementFacts {
  readonly lastEnd: TurnEnd | undefined
  readonly lastEndUnseen: boolean
}

const finishedOnItsOwnAt = ({ pullRequest, issueDoneAt }: SettlementFacts) => {
  if (pullRequest === undefined) return issueDoneAt

  return Predicate.isTagged(pullRequest, "Merged") ? pullRequest.mergedAt : undefined
}

const finishedAt = (facts: SettlementFacts) => {
  const onItsOwn = finishedOnItsOwnAt(facts)
  const byHand = facts.settledByHand

  if (onItsOwn === undefined || byHand === undefined) return onItsOwn ?? byHand

  return DateTime.max(onItsOwn, byHand)
}

export const isSettledBy = (facts: SettlementFacts) => {
  if (facts.waiting || facts.running || facts.backgrounded || facts.thread.lead !== null)
    return false

  const at = finishedAt(facts)

  return (
    at !== undefined &&
    (facts.keptGoing === undefined || DateTime.isGreaterThan(at, facts.keptGoing))
  )
}

export const shownEnd = (thread: Pick<Thread, "forReview">, end: TurnEnd | undefined) =>
  end === undefined || thread.forReview || Predicate.isTagged(end.ending, "Stopped") ? null : end

export const standingOf = (facts: StandingFacts): ThreadStanding => {
  if (facts.waiting) return StandingWaiting.make({})

  if (facts.running) return StandingWorking.make({})

  const ended = shownEnd(facts.thread, facts.lastEnd)
  const atRest = { ended, unseen: ended !== null && facts.lastEndUnseen }

  if (facts.backgrounded) return StandingBackgrounded.make(atRest)

  return isSettledBy(facts) ? StandingSettled.make(atRest) : StandingIdle.make(atRest)
}
