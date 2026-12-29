import {
  type ConnectionError,
  defaultSubscriptionKinds,
  type Event,
  type PullRequestRef,
  PullRequestSubject,
  referenceKey,
  referenceText,
  sameReference,
  type SettingsError,
  ThreadError,
} from "@glass/contracts"
import { Array as Arr, Context, Effect, Layer, Predicate, Ref, Stream } from "effect"
import { EventLog } from "./EventLog"
import { endedEvent, lastToldIds, recorded, standingEvents } from "./gitHubEvents"
import { GitHubClient } from "./github/GitHubClient"
import type { MergedPullRequest } from "./github/merging"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import {
  isRepositoryOf,
  type Mirror,
  mirroredPullRequest,
  leftTheMirror,
  PullRequestMirror,
} from "./PullRequestMirror"
import { Subscriptions } from "./Subscriptions"
import { TrackedRepositories } from "./TrackedRepositories"
import { warn } from "./diagnosticLog"

const refuse = (message: string) => Effect.fail(new ThreadError({ message }))

export class GitHubSource extends Context.Service<
  GitHubSource,
  {
    readonly subject: (
      pullRequest: PullRequestRef,
    ) => Effect.Effect<
      typeof PullRequestSubject.Type,
      ThreadError | SettingsError | ConnectionError
    >
    readonly standing: (pullRequest: PullRequestRef) => Effect.Effect<ReadonlyArray<Event> | null>
    readonly cursorBeforeStanding: (
      pullRequest: PullRequestRef,
    ) => Effect.Effect<number, Effect.Error<EventLog["Service"]["latestId"]>>
    readonly recordMerged: (merged: MergedPullRequest) => Effect.Effect<void, ThreadError>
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

      const subscribed = subscriptions
        .about("github")
        .pipe(
          Effect.map((states) =>
            states.flatMap(({ subject }) =>
              Predicate.isTagged(subject, "PullRequest") ? [subject.pullRequest] : [],
            ),
          ),
        )

      const recordEnded = Effect.fnUntraced(function* (mirrored: Mirror | undefined) {
        if (mirrored === undefined) return

        const gone = Arr.dedupeWith(
          (yield* subscribed).filter((pullRequest) => leftTheMirror(mirrored, pullRequest)),
          sameReference,
        )

        const seen = yield* Ref.updateAndGet(
          endedSeen,
          (before) => new Set(gone.map(referenceKey).filter((key) => before.has(key))),
        )

        const unseen = gone.filter((pullRequest) => !seen.has(referenceKey(pullRequest)))

        if (unseen.length === 0) return

        const ended = Arr.zip(unseen, yield* lookUp(unseen)).flatMap(([pullRequest, found]) => {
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
        subscribed.pipe(
          Effect.catch((cause) =>
            warn("Couldn't read which PRs have a Subscription", cause).pipe(
              Effect.as<ReadonlyArray<PullRequestRef>>([]),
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
        subject: Effect.fnUntraced(function* (pullRequest) {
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

          return PullRequestSubject.make({ pullRequest: found.summary.ref })
        }),
        standing,
        recordMerged: Effect.fn("GitHubSource.recordMerged")(function* ({ ref, state }) {
          if (!(yield* subscribed).some((pullRequest) => sameReference(pullRequest, ref))) return

          yield* events.record("github", recorded([endedEvent(ref, "merged", state.mergedAt)]))
        }),
        cursorBeforeStanding: Effect.fnUntraced(function* (pullRequest) {
          const latest = yield* events.latestId

          const stands = ((yield* standing(pullRequest)) ?? []).filter((event) =>
            defaultSubscriptionKinds.includes(event._tag),
          )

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
