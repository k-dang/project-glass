import {
  ChecksWaitSubject,
  PullRequestSubject,
  type ConnectionError,
  type Event,
  type PullRequestRef,
  referenceKey,
  referenceText,
  sameReference,
  type SettingsError,
  ThreadError,
} from "@glass/contracts"
import { Array as Arr, Context, DateTime, Effect, Layer, Ref, Stream } from "effect"
import { checksWaitResult, observationOf } from "./checksWait"
import { randomUUID } from "node:crypto"
import { EventLog } from "./EventLog"
import { endedEvent, lastToldIds, recorded, standingEvents } from "./gitHubEvents"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import {
  isRepositoryOf,
  type Mirror,
  mirroredPullRequest,
  leftTheMirror,
  PullRequestMirror,
} from "./PullRequestMirror"
import { Subscriptions, type NewSubscription } from "./Subscriptions"
import { TrackedRepositories } from "./TrackedRepositories"
import { warn } from "./diagnosticLog"

const refuse = (message: string) => Effect.fail(new ThreadError({ message }))

export class GitHubSource extends Context.Service<
  GitHubSource,
  {
    readonly prepare: (
      pullRequest: PullRequestRef,
      wait?: Pick<ChecksWaitSubject, "head" | "deadline">,
    ) => NewSubscription<ThreadError | SettingsError | ConnectionError>["prepare"]
    readonly standing: (pullRequest: PullRequestRef) => Effect.Effect<ReadonlyArray<Event> | null>
    readonly cursorBeforeStanding: (
      pullRequest: PullRequestRef,
    ) => Effect.Effect<number, Effect.Error<EventLog["Service"]["latestId"]>>
  }
>()("@glass/server/GitHubSource") {
  static readonly layer = Layer.effect(
    GitHubSource,
    Effect.gen(function* () {
      const subscriptions = yield* Subscriptions
      const tracked = yield* TrackedRepositories
      const github = yield* GitHubClient
      const mirror = yield* PullRequestMirror
      const events = yield* EventLog
      const endedSeen = yield* Ref.make<ReadonlySet<string>>(new Set())

      const lookUp = (pullRequests: ReadonlyArray<PullRequestRef>) =>
        github
          .queuedPullRequests(pullRequests)
          .pipe(Effect.provideService(BackgroundGitHubRequest, true))

      const recordEnded = Effect.fnUntraced(function* (mirrored: Mirror | undefined) {
        if (mirrored === undefined) return

        const coverage = yield* subscriptions.githubCoverage
        const waits = coverage.waits.filter((wait) => leftTheMirror(mirrored, wait.pullRequest))

        const gone = Arr.dedupeWith(
          coverage.pullRequests.filter((pullRequest) => leftTheMirror(mirrored, pullRequest)),
          sameReference,
        )

        const seen = yield* Ref.updateAndGet(
          endedSeen,
          (before) => new Set(gone.map(referenceKey).filter((key) => before.has(key))),
        )

        const unseen = gone.filter((pullRequest) => !seen.has(referenceKey(pullRequest)))

        if (unseen.length === 0 && waits.length === 0) return

        const refs = Arr.dedupeWith(
          [...unseen, ...waits.map((wait) => wait.pullRequest)],
          sameReference,
        )

        const foundByRef = new Map(
          Arr.zip(refs, yield* lookUp(refs)).map(([ref, found]) => [referenceKey(ref), found]),
        )

        const now = yield* DateTime.now
        yield* events.record(
          "github",
          waits.flatMap((wait) => {
            const found = foundByRef.get(referenceKey(wait.pullRequest))

            return found ? checksWaitResult(wait, now, observationOf(found)) : []
          }),
        )

        const ended = unseen.flatMap((pullRequest) => {
          const found = foundByRef.get(referenceKey(pullRequest))

          if (found?.state === "merged" && found.mergedAt !== null)
            return [{ pullRequest, event: endedEvent(found.summary.ref, "merged", found.mergedAt) }]

          return found?.state === "closed" && found.closedAt !== null
            ? [{ pullRequest, event: endedEvent(found.summary.ref, "closed", found.closedAt) }]
            : []
        })

        yield* events.record("github", recorded(ended.map(({ event }) => event)))
        yield* Ref.update(
          endedSeen,
          (before) =>
            new Set([...before, ...ended.map(({ pullRequest }) => referenceKey(pullRequest))]),
        )
      })

      yield* Stream.zipLatest(mirror.changes, subscriptions.changes).pipe(
        Stream.runForEach(([mirrored]) =>
          recordEnded(mirrored).pipe(
            Effect.catch((cause) => warn("Couldn't record which subscribed PRs ended", cause)),
          ),
        ),
        Effect.forkScoped,
      )

      yield* mirror.readInDetail(() =>
        subscriptions.githubCoverage.pipe(
          Effect.catch((cause) =>
            warn("Couldn't read which PRs have a Subscription", cause).pipe(
              Effect.as({ pullRequests: [], waits: [] }),
            ),
          ),
        ),
      )

      const standing = (pullRequest: PullRequestRef) =>
        mirror.afterSync.pipe(
          Effect.map((mirrored) => {
            const pr =
              mirrored === undefined ? undefined : mirroredPullRequest(mirrored, pullRequest)

            return pr === undefined ? null : standingEvents(pr)
          }),
        )

      return GitHubSource.of({
        prepare: Effect.fnUntraced(function* (pullRequest, wait) {
          if (!(yield* tracked.list).some(isRepositoryOf(pullRequest)))
            return yield* refuse(
              `Glass only knows PRs in the repositories the user follows or a Thread works in, and ${pullRequest.owner}/${pullRequest.repo} is neither. Ask the user to follow it in Glass.`,
            )

          const [found] = yield* lookUp([pullRequest])

          if (found == null)
            return yield* refuse(
              `GitHub has no PR ${referenceText(pullRequest)}, or the user's GitHub login can't see it.`,
            )

          if (found.state === "merged" || found.state === "closed")
            return yield* refuse(
              `PR ${referenceText(pullRequest)} has already ${found.state}, so there's nothing left to tell you about.`,
            )

          if (!wait) return { subject: PullRequestSubject.make({ pullRequest: found.summary.ref }) }

          const subject = ChecksWaitSubject.make({
            id: randomUUID(),
            pullRequest: found.summary.ref,
            ...wait,
          })

          const [initial] = checksWaitResult(subject, yield* DateTime.now, observationOf(found))

          return { subject, initial }
        }),
        standing,
        cursorBeforeStanding: Effect.fnUntraced(function* (pullRequest) {
          // WARNING: read the latest id first, or an Event logged during the other reads is never told.
          const latest = yield* events.latestId
          const stands = (yield* standing(pullRequest)) ?? []

          const logged = (yield* events.after([
            { source: "github", subject: referenceKey(pullRequest), after: 0 },
          ])).map((found) => found.logged)

          const told = stands.map((event) => ({ event, ids: lastToldIds(event, logged) }))

          yield* events.record(
            "github",
            recorded(told.flatMap(({ event, ids }) => (ids === null ? [event] : []))),
          )

          return Math.min(latest, ...told.flatMap(({ ids }) => ids ?? []).map((id) => id - 1))
        }),
      })
    }),
  )
}
