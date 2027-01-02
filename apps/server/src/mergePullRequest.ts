import type { MergeAction, Revision } from "@glass/contracts"
import { Effect } from "effect"
import { warn } from "./diagnosticLog"
import { GitHubClient } from "./github/GitHubClient"
import type { MergedPullRequest } from "./github/merging"
import { GitHubSource } from "./GitHubSource"
import { PullRequestLists } from "./PullRequestLists"
import { PullRequestStatuses } from "./pullRequestStatus"
import { ThreadPullRequests } from "./ThreadPullRequests"

export const mergePullRequest = Effect.gen(function* () {
  const github = yield* GitHubClient
  const status = yield* PullRequestStatuses
  const gitHubSource = yield* GitHubSource
  const threadPullRequests = yield* ThreadPullRequests
  const lists = yield* PullRequestLists

  // WARNING: Settling before recording lets a running refresh end the Subscription untold.
  const recordMerged = (merged: MergedPullRequest) =>
    gitHubSource.recordMerged(merged).pipe(
      Effect.andThen(threadPullRequests.recordMerged(merged)),
      Effect.catch((error) => warn("Couldn't record a merge", error)),
    )

  return Effect.fn("mergePullRequest")(function* (
    pullRequestId: string,
    revision: Revision,
    action: MergeAction,
  ) {
    const merged = yield* github.mergePullRequest(pullRequestId, revision, action)
    yield* status.reread(pullRequestId)

    if (merged !== null) yield* recordMerged(merged)
  }, Effect.ensuring(lists.refreshSoon))
})
