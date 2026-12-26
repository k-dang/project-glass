import {
  ChangesRequestedEvent,
  ChecksFailedEvent,
  ChecksPassedEvent,
  type Event,
  type LoggedEvent,
  type PullRequestEvent,
  MergeConflictClearedEvent,
  MergeConflictEvent,
  PullRequestClosedEvent,
  PullRequestMergedEvent,
  type PullRequestRef,
  referenceKey,
  ReviewFeedbackEvent,
  UserCommentEvent,
  type WaitingReviewThread,
} from "@glass/contracts"
import { Array as Arr, DateTime, Predicate } from "effect"
import type { NewEvent } from "./EventLog"
import type { SubscribedDetails } from "./github/repositoryPullRequests"
import type { Mirror, MirroredPullRequest } from "./PullRequestMirror"

export type EndedState = "merged" | "closed"

type Detailed = MirroredPullRequest & { readonly details: SubscribedDetails }

const isDetailed = (pr: MirroredPullRequest): pr is Detailed => pr.details !== null

const checksEvents = (
  was: Detailed | undefined,
  now: Detailed,
): ReadonlyArray<PullRequestEvent> => {
  const moved = was?.head !== now.head || was.checks !== now.checks

  if (now.checks === "passing")
    return moved ? [ChecksPassedEvent.make({ pullRequest: now.ref, head: now.head })] : []

  const checks = now.details.failingChecks.map(({ name, url }) => ({ name, url }))

  return (moved || was.details.failingChecks.length === 0) &&
    now.checks === "failing" &&
    Arr.isReadonlyArrayNonEmpty(checks)
    ? [ChecksFailedEvent.make({ pullRequest: now.ref, head: now.head, checks })]
    : []
}

const reviewFeedbackEvents = (
  was: Detailed | undefined,
  now: Detailed,
): ReadonlyArray<PullRequestEvent> => {
  const waitedBefore = new Set(
    (was?.details.reviewThreads ?? []).flatMap(({ comments }) => comments.at(-1)?.id ?? []),
  )

  const reviewThreads = now.details.reviewThreads.flatMap(
    ({ id, path, line, comments }): ReadonlyArray<WaitingReviewThread> => {
      const waiting = comments.at(-1)

      if (waiting?.countsForReviewEvents !== true || waitedBefore.has(waiting.id)) return []

      const written = comments.flatMap(({ countsForReviewEvents, ...comment }) =>
        countsForReviewEvents ? [comment] : [],
      )

      return Arr.isReadonlyArrayNonEmpty(written) ? [{ id, path, line, comments: written }] : []
    },
  )

  return Arr.isReadonlyArrayNonEmpty(reviewThreads)
    ? [ReviewFeedbackEvent.make({ pullRequest: now.ref, reviewThreads })]
    : []
}

const changesRequestedEvents = (
  was: Detailed | undefined,
  now: Detailed,
): ReadonlyArray<PullRequestEvent> => {
  const requestedBefore = new Set(
    (was?.details.changesRequested ?? []).map(({ reviewId }) => reviewId),
  )

  const reviewers = Arr.dedupe(
    now.details.changesRequested.flatMap(({ reviewId, author, countsForReviewEvents }) =>
      countsForReviewEvents && !requestedBefore.has(reviewId) ? [author] : [],
    ),
  )

  return Arr.isReadonlyArrayNonEmpty(reviewers)
    ? [ChangesRequestedEvent.make({ pullRequest: now.ref, reviewers })]
    : []
}

const mergeConflictEvents = (
  was: Detailed | undefined,
  now: Detailed,
): ReadonlyArray<PullRequestEvent> => {
  const before = was?.details.mergeConflict ?? null
  const after = now.details.mergeConflict

  if (after === true && before !== true)
    return [MergeConflictEvent.make({ pullRequest: now.ref, base: now.details.base })]

  return after === false && before === true
    ? [MergeConflictClearedEvent.make({ pullRequest: now.ref })]
    : []
}

const userCommentEvents = (
  was: Detailed | undefined,
  now: Detailed,
): ReadonlyArray<PullRequestEvent> => {
  const before = new Set((was?.details.viewerComments ?? []).map(({ id }) => id))

  return now.details.viewerComments.flatMap((comment) =>
    before.has(comment.id) ? [] : [UserCommentEvent.make({ pullRequest: now.ref, ...comment })],
  )
}

const changesOf = (was: Detailed | undefined, now: Detailed) => [
  ...checksEvents(was, now),
  ...reviewFeedbackEvents(was, now),
  ...changesRequestedEvents(was, now),
  ...mergeConflictEvents(was, now),
]

export const standingEvents = (pr: MirroredPullRequest): ReadonlyArray<PullRequestEvent> | null =>
  isDetailed(pr) ? changesOf(undefined, pr) : null

const toldItems = (event: Event): ReadonlyArray<string> => {
  if (Predicate.isTagged(event, "ChecksPassed")) return [event.head]

  if (Predicate.isTagged(event, "ChecksFailed"))
    return [[event.head, ...event.checks.map(({ name, url }) => `${name} ${url}`)].join("\n")]

  if (Predicate.isTagged(event, "ReviewFeedback"))
    return event.reviewThreads.flatMap(({ comments }) => comments.map(({ id }) => id))

  return Predicate.isTagged(event, "ChangesRequested") ? event.reviewers : [event._tag]
}

export const lastToldIds = (
  standing: PullRequestEvent,
  logged: ReadonlyArray<LoggedEvent>,
): ReadonlyArray<number> | null => {
  const ids = toldItems(standing).map(
    (item) =>
      logged.findLast(
        ({ event }) => event._tag === standing._tag && toldItems(event).includes(item),
      )?.id,
  )

  return ids.every(Predicate.isNotUndefined) ? ids : null
}

const pullRequestsOf = (mirror: Mirror) =>
  mirror.repositories.flatMap(({ pullRequests }) => pullRequests)

export const eventsBetween = (
  before: Mirror | undefined,
  after: Mirror,
): ReadonlyArray<PullRequestEvent> => {
  const known = new Map(
    (before === undefined ? [] : pullRequestsOf(before)).flatMap((pr) =>
      isDetailed(pr) ? [[pr.id, pr] as const] : [],
    ),
  )

  return pullRequestsOf(after).flatMap((pr) =>
    isDetailed(pr)
      ? [...changesOf(known.get(pr.id), pr), ...userCommentEvents(known.get(pr.id), pr)]
      : [],
  )
}

export const endedEvent = (
  pullRequest: PullRequestRef,
  state: EndedState,
  at: DateTime.Utc,
): PullRequestEvent =>
  state === "merged"
    ? PullRequestMergedEvent.make({ pullRequest, mergedAt: at })
    : PullRequestClosedEvent.make({ pullRequest, closedAt: at })

const endedAt = (event: PullRequestEvent) => {
  if (Predicate.isTagged(event, "PullRequestMerged")) return event.mergedAt

  return Predicate.isTagged(event, "PullRequestClosed") ? event.closedAt : undefined
}

export const recorded = (events: ReadonlyArray<PullRequestEvent>) =>
  events.map((event): NewEvent => {
    const subject = referenceKey(event.pullRequest)

    if (Predicate.isTagged(event, "UserComment"))
      return { event, subject, once: `${event._tag} ${event.id}` }

    const at = endedAt(event)

    return at === undefined
      ? { event, subject }
      : { event, subject, once: `${event._tag} ${subject} ${DateTime.formatIso(at)}` }
  })
