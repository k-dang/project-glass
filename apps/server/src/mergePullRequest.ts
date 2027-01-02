import type { MergeAction, Revision } from "@glass/contracts"
import { Effect, Layer, Stream } from "effect"
import { warn } from "./diagnosticLog"
import { GitHubClient } from "./github/GitHubClient"
import type { MergedPullRequest } from "./github/merging"
import { GitHubSource } from "./GitHubSource"
import { PullRequestLists } from "./PullRequestLists"
import { PullRequestStatuses } from "./pullRequestStatus"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { withUnit } from "./wideEvents"

const mergeRecorder = Effect.gen(function* () {
  const gitHubSource = yield* GitHubSource
  const threadPullRequests = yield* ThreadPullRequests

  // WARNING: Settling before recording lets a running refresh end the Subscription untold.
  return (merged: MergedPullRequest) =>
    gitHubSource.recordMerged(merged).pipe(
      Effect.andThen(threadPullRequests.recordMerged(merged)),
      Effect.catch((error) => warn("Couldn't record a merge", error)),
    )
})

export const RecordSeenMerges = Layer.effectDiscard(
  Effect.gen(function* () {
    const recordMerged = yield* mergeRecorder
    const merges = yield* (yield* PullRequestStatuses).subscribeMerges

    yield* merges.pipe(
      Stream.runForEach((merged) => recordMerged(merged).pipe(withUnit("RecordSeenMerges"))),
      Effect.forkScoped,
    )
  }),
)

export const mergePullRequest = Effect.gen(function* () {
  const github = yield* GitHubClient
  const status = yield* PullRequestStatuses
  const lists = yield* PullRequestLists
  const recordMerged = yield* mergeRecorder

  return Effect.fn("mergePullRequest")(function* (
    pullRequestId: string,
    revision: Revision,
    action: MergeAction,
  ) {
    const merged = yield* github.mergePullRequest(pullRequestId, revision, action)
    yield* status.merged(pullRequestId)

    if (merged !== null) yield* recordMerged(merged)
  }, Effect.ensuring(lists.refreshSoon))
})
