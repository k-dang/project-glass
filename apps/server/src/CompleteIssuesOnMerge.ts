import { type Issue, type IssueMerge, referenceKey } from "@glass/contracts"
import { Array as Arr, Effect, Layer, Stream, Equal, Predicate } from "effect"
import { withUnit } from "./wideEvents"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { askedMerge, Issues } from "./Issues"
import {
  type Mirror,
  mirroredPullRequest,
  mirroredRevision,
  leftTheMirror,
  PullRequestMirror,
} from "./PullRequestMirror"
import { warn } from "./diagnosticLog"

export const CompleteIssuesOnMerge = Layer.effectDiscard(
  Effect.gen(function* () {
    const issues = yield* Issues
    const mirror = yield* PullRequestMirror
    const github = yield* GitHubClient

    const reviewChanged = Effect.fnUntraced(function* (
      asks: Arr.NonEmptyArray<{ issue: Issue; merge: IssueMerge }>,
      mirrored: Mirror,
    ) {
      const { pullRequest } = asks[0].merge
      const pr = mirroredPullRequest(mirrored, pullRequest)

      if (!pr) return

      const seen = mirroredRevision(pr)
      const changed = asks.filter(({ merge }) => !Equal.equals(merge.revision, seen))

      if (changed.length === 0) return

      const current = yield* github
        .currentRevision(pr.id)
        .pipe(Effect.provideService(BackgroundGitHubRequest, true))

      for (const { issue, merge } of changed) {
        if (!Equal.equals(merge.revision, current))
          yield* issues.requestReview(issue, { pullRequest, revision: current })
      }
    })

    const clear = Effect.fnUntraced(function* (
      listed: ReadonlyArray<Issue>,
      mirrored: Mirror | undefined,
    ) {
      if (mirrored === undefined) return

      const requests = listed.flatMap((issue) => {
        const { standing } = issue

        return Predicate.isTagged(standing, "NeedsYou") && standing.merge
          ? [{ issue, merge: standing.merge }]
          : []
      })

      const groups = Arr.groupBy(requests, ({ merge }) => referenceKey(merge.pullRequest))

      yield* Effect.forEach(
        Object.values(groups),
        (group) =>
          reviewChanged(group, mirrored).pipe(
            Effect.catch((error) => warn("Couldn't check a merge request", error)),
          ),
        { discard: true, concurrency: 4 },
      )

      const asked = listed.flatMap(({ standing }) => {
        if (Predicate.isTagged(standing, "InProgress") && standing.review?.closed) return []

        return askedMerge(standing) ?? []
      })

      const gone = Arr.dedupeWith(asked, (a, b) => referenceKey(a) === referenceKey(b)).filter(
        (pullRequest) => leftTheMirror(mirrored, pullRequest),
      )

      if (gone.length === 0) return

      const found = yield* github
        .queuedPullRequests(gone)
        .pipe(Effect.provideService(BackgroundGitHubRequest, true))

      const ended = Arr.zip(gone, found)

      const merged = ended.flatMap(([pullRequest, lookedUp]) =>
        lookedUp?.state === "merged" ? [pullRequest] : [],
      )

      const closed = new Set(
        ended.flatMap(([pr, result]) => (result?.state === "closed" ? [referenceKey(pr)] : [])),
      )

      for (const issue of listed) {
        const { standing } = issue

        const request = Predicate.isTagged(standing, "NeedsYou")
          ? standing.merge
          : Predicate.isTagged(standing, "InProgress")
            ? standing.review
            : undefined

        if (request && closed.has(referenceKey(request.pullRequest))) {
          yield* issues.requestReview(issue, {
            pullRequest: request.pullRequest,
            revision: request.revision,
            closed: true,
          })
        }
      }

      if (merged.length > 0) yield* issues.completeMerged(merged)
    })

    yield* Stream.zipLatest(issues.watch(), mirror.changes).pipe(
      Stream.runForEach(([listed, mirrored]) =>
        clear(listed, mirrored).pipe(
          Effect.catch((error) =>
            warn("Couldn't mark done an Issue whose asked merge happened", error),
          ),
          withUnit("CompleteIssuesOnMerge"),
        ),
      ),
      Effect.forkScoped,
    )
  }),
)
