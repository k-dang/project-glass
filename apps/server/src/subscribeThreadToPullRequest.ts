import {
  defaultSubscriptionKinds,
  type PullRequestRef,
  PullRequestSubject,
  referenceText,
  sameReference,
  ThreadError,
} from "@glass/contracts"
import { DateTime, Effect, Predicate } from "effect"
import { GitHubSource } from "./GitHubSource"
import { PullRequestLists } from "./PullRequestLists"
import { Subscriptions } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { ThreadStandings } from "./ThreadStandings"

const NOTE = "The user turned this Subscription on in Glass: look after this Thread's own PR."

export const subscribeThreadToPullRequest = Effect.gen(function* () {
  const threadPullRequests = yield* ThreadPullRequests
  const threads = yield* Threads
  const standings = yield* ThreadStandings
  const subscriptions = yield* Subscriptions
  const gitHub = yield* GitHubSource
  const lists = yield* PullRequestLists

  return Effect.fn("subscribeThreadToPullRequest")(function* (
    threadId: string,
    pullRequest: PullRequestRef,
  ) {
    const own = (yield* threadPullRequests.ofThread(threadId)).find(
      ({ ref, state }) => Predicate.isTagged(state, "Open") && sameReference(ref, pullRequest),
    )

    if (own === undefined)
      return yield* new ThreadError({
        message: `${referenceText(pullRequest)} isn't an open PR of this Thread.`,
      })

    const deliveredThrough = yield* gitHub
      .cursorBeforeStanding(own.ref)
      .pipe(Effect.mapError(({ message }) => new ThreadError({ message })))

    yield* threads.saveFor(threadId, {
      check: standings.isSettled(threadId).pipe(
        Effect.flatMap((settled) =>
          settled
            ? new ThreadError({
                message: "This Thread is Settled. Bring it back or write to it first.",
              })
            : Effect.void,
        ),
      ),
      save: subscriptions.follow(threadId, {
        subject: PullRequestSubject.make({ pullRequest: own.ref }),
        kinds: defaultSubscriptionKinds,
        note: NOTE,
        since: yield* DateTime.now,
        deliveredThrough,
      }),
    })

    return yield* lists.refreshSoon
  })
})
