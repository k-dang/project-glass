import { type PullRequestRef, referenceKey } from "@glass/contracts"
import { Array as Arr, Effect, Layer, Ref, Stream } from "effect"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { askedMerge, Issues } from "./Issues"
import { type Mirror, leftTheMirror, PullRequestMirror } from "./PullRequestMirror"

export const CompleteIssuesOnMerge = Layer.effectDiscard(
  Effect.gen(function* () {
    const issues = yield* Issues
    const mirror = yield* PullRequestMirror
    const github = yield* GitHubClient
    const closed = yield* Ref.make<ReadonlySet<string>>(new Set())

    const clear = Effect.fnUntraced(function* (
      asked: ReadonlyArray<PullRequestRef>,
      mirrored: Mirror | undefined,
    ) {
      if (mirrored === undefined) return

      const known = yield* Ref.get(closed)

      const gone = asked.filter(
        (pullRequest) =>
          !known.has(referenceKey(pullRequest)) && leftTheMirror(mirrored, pullRequest),
      )

      if (gone.length === 0) return

      const found = yield* github
        .queuedPullRequests(gone)
        .pipe(Effect.provideService(BackgroundGitHubRequest, true))

      const ended = Arr.zip(gone, found)

      const merged = ended.flatMap(([pullRequest, lookedUp]) =>
        lookedUp?.state === "merged" ? [pullRequest] : [],
      )

      yield* Ref.update(
        closed,
        (before) =>
          new Set([
            ...before,
            ...ended.flatMap(([pullRequest, lookedUp]) =>
              lookedUp?.state === "closed" ? [referenceKey(pullRequest)] : [],
            ),
          ]),
      )

      if (merged.length > 0) yield* issues.completeMerged(merged)
    })

    const asked = issues.watch().pipe(
      Stream.map((listed) =>
        Arr.dedupeWith(
          listed.flatMap(({ standing }) => {
            const pullRequest = askedMerge(standing)

            return pullRequest === undefined ? [] : [pullRequest]
          }),
          (a, b) => referenceKey(a) === referenceKey(b),
        ),
      ),
    )

    yield* Stream.zipLatest(asked, mirror.changes).pipe(
      Stream.runForEach(([pullRequests, mirrored]) =>
        clear(pullRequests, mirrored).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Couldn't mark done an Issue whose asked merge happened", error),
          ),
          Effect.withSpan("CompleteIssuesOnMerge", { root: true }),
        ),
      ),
      Effect.forkScoped,
    )
  }),
)
