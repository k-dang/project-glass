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
import { Array as Arr, DateTime, Predicate } from "effect"

export interface SettlementFacts {
  readonly thread: Pick<Thread, "lead" | "forReview" | "sideChat">
  readonly waiting: boolean
  readonly running: boolean
  readonly backgrounded: boolean
  readonly pullRequests: ReadonlyArray<ThreadPullRequest["state"]>
  readonly closedByLead: DateTime.Utc | undefined
  readonly keptGoing: DateTime.Utc | undefined
  readonly settledByHand: DateTime.Utc | undefined
}

export interface StandingFacts extends SettlementFacts {
  readonly lastEnd: TurnEnd | undefined
  readonly lastEndUnseen: boolean
}

export const pullRequestsFinishedAt = (pullRequests: ReadonlyArray<ThreadPullRequest["state"]>) => {
  if (pullRequests.some(Predicate.isTagged("Open"))) return undefined

  const merged = pullRequests.flatMap((state) =>
    Predicate.isTagged(state, "Merged") ? [state.mergedAt] : [],
  )

  return Arr.isReadonlyArrayNonEmpty(merged) ? Arr.max(merged, DateTime.Order) : undefined
}

interface Holding {
  readonly has: (threadId: string) => boolean
}

export const activityWithSideChats = (
  threadId: string,
  sideChats: ReadonlyArray<string>,
  now: { readonly waiting: Holding; readonly running: Holding; readonly backgrounded: Holding },
) => ({
  waiting: [threadId, ...sideChats].some((id) => now.waiting.has(id)),
  running: now.running.has(threadId),
  backgrounded:
    now.backgrounded.has(threadId) ||
    sideChats.some((id) => now.running.has(id) || now.backgrounded.has(id)),
})

const finishedOnItsOwnAt = ({ pullRequests, closedByLead }: SettlementFacts) =>
  pullRequests.length === 0 ? closedByLead : pullRequestsFinishedAt(pullRequests)

const isAfterKeptGoing = (
  settledAt: DateTime.Utc | undefined,
  keptGoing: DateTime.Utc | undefined,
) =>
  settledAt !== undefined &&
  (keptGoing === undefined || DateTime.isGreaterThan(settledAt, keptGoing))

export const isPutAway = ({
  settledByHand,
  keptGoing,
}: Pick<SettlementFacts, "settledByHand" | "keptGoing">) =>
  isAfterKeptGoing(settledByHand, keptGoing)

const finishedAt = (facts: SettlementFacts) => {
  const onItsOwn = facts.thread.lead === null ? finishedOnItsOwnAt(facts) : undefined
  const byHand = facts.settledByHand

  if (onItsOwn === undefined || byHand === undefined) return onItsOwn ?? byHand

  return DateTime.max(onItsOwn, byHand)
}

export const isSettledBy = (facts: SettlementFacts) => {
  if (facts.waiting || facts.running || facts.backgrounded || facts.thread.sideChat !== null)
    return false

  return isAfterKeptGoing(finishedAt(facts), facts.keptGoing)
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
