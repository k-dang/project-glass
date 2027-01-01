import {
  ActivityLogError,
  type ConnectionError,
  type FollowedRepository,
  type GitHubUnavailable,
  type LatestPullRequestListings,
  ListFailed,
  Listed,
  noListings,
  PullRequestList,
  type PullRequestListings,
  referenceKey,
  type RepositoryListing,
  RepositoryPullRequests,
  RepositoryUnavailable,
  repositoryKey,
  type SettingsError,
} from "@glass/contracts"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Predicate,
  Stream,
  SubscriptionRef,
} from "effect"
import { withUnit } from "./wideEvents"
import { ActivityLog } from "./ActivityLog"
import { FollowedRepositories } from "./FollowedRepositories"
import { TrackedRepositories } from "./TrackedRepositories"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import {
  type Mirror,
  type MirroredPullRequest,
  mirrorOf,
  PullRequestMirror,
  summaryOf,
} from "./PullRequestMirror"
import { Threads } from "./Threads"
import { WriteLock } from "./writeLock"
import { warn } from "./diagnosticLog"

const listsLock = WriteLock.keyed("PullRequestLists.list")

const listsKey = "lists"

const holdingLists = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(listsLock.held, effect)

const WATCHED_EVERY = Duration.seconds(30)

const UNWATCHED_EVERY = Duration.minutes(2)

const STALE = Number.NEGATIVE_INFINITY

interface Pace {
  readonly watchers: number
  readonly syncedAt: number | undefined
}

interface Touched {
  readonly touched: ReadonlySet<string>
  readonly problem: ActivityLogError | null
}

interface Viewer {
  readonly login: string
  readonly teams: ReadonlySet<string>
  readonly touched: ReadonlySet<string>
}

const viewerOf = (mirror: Mirror, login: string, touched: ReadonlySet<string>): Viewer => ({
  login,
  teams: new Set(mirror.teams),
  touched,
})

const belongs: Record<PullRequestList, (pr: MirroredPullRequest, viewer: Viewer) => boolean> = {
  "needs-review": (pr, viewer) =>
    !pr.viewerIsAuthor &&
    !pr.isDraft &&
    (pr.requestedUsers.includes(viewer.login.toLowerCase()) ||
      pr.requestedTeams.some((team) => viewer.teams.has(team))),
  "my-prs": (pr) => pr.viewerIsAuthor,
  reviewing: (pr, viewer) =>
    !pr.viewerIsAuthor &&
    !pr.isDraft &&
    (viewer.touched.has(referenceKey(pr.ref)) || pr.viewerHasDrafts || pr.viewerHasSubmittedReview),
}

interface RepositoryRows {
  readonly repository: FollowedRepository
  readonly mirrored: boolean
  readonly pullRequests: ReadonlyArray<MirroredPullRequest>
}

const classify = (
  mirror: Mirror,
  followed: ReadonlyArray<FollowedRepository>,
  viewer: Viewer,
): Readonly<Record<PullRequestList, ReadonlyArray<RepositoryRows>>> => {
  const rows = (list: PullRequestList) =>
    followed.map((repository): RepositoryRows => {
      const mirrored = mirrorOf(mirror, repository)

      return {
        repository,
        mirrored: mirrored !== undefined,
        pullRequests: (mirrored?.pullRequests ?? []).filter((pr) => belongs[list](pr, viewer)),
      }
    })

  return {
    "needs-review": rows("needs-review"),
    "my-prs": rows("my-prs"),
    reviewing: rows("reviewing"),
  }
}

const listingsOf = (
  lists: ReturnType<typeof classify>,
  touched: Touched,
  failures: ReadonlyMap<string, GitHubUnavailable>,
): PullRequestListings => {
  const listings = (rows: ReadonlyArray<RepositoryRows>) =>
    rows.flatMap(({ repository, mirrored, pullRequests }): ReadonlyArray<RepositoryListing> => {
      const failure = failures.get(repositoryKey(repository))
      const summaries = pullRequests.map(summaryOf)

      if (failure !== undefined) {
        return [new RepositoryUnavailable({ repository, error: failure, pullRequests: summaries })]
      }

      return mirrored ? [new RepositoryPullRequests({ repository, pullRequests: summaries })] : []
    })

  return {
    "needs-review": listings(lists["needs-review"]),
    "my-prs": listings(lists["my-prs"]),
    reviewing: listings(lists.reviewing),
    reviewingProblem: touched.problem,
  }
}

const shownIn = (lists: ReturnType<typeof classify>) => [
  ...new Map(
    Object.values(lists)
      .flat()
      .flatMap(({ pullRequests }) => pullRequests)
      .map((pr) => [pr.id, pr]),
  ).values(),
]

interface LastSync {
  readonly failures: ReadonlyMap<string, GitHubUnavailable>
  readonly problem: SettingsError | ConnectionError | null
}

export class PullRequestLists extends Context.Service<
  PullRequestLists,
  {
    readonly list: () => Effect.Effect<PullRequestListings, SettingsError | ConnectionError>
    readonly watch: () => Stream.Stream<LatestPullRequestListings>
    readonly failedRefreshes: Stream.Stream<unknown>
    readonly refreshSoon: Effect.Effect<void>
    readonly refreshRepository: (repository: FollowedRepository) => Effect.Effect<void>
  }
>()("@glass/server/PullRequestLists") {
  static readonly layer = Layer.effect(
    PullRequestLists,
    Effect.gen(function* () {
      const repositories = yield* FollowedRepositories
      const trackedRepositories = yield* TrackedRepositories
      const github = yield* GitHubClient
      const activity = yield* ActivityLog
      const pullRequests = yield* PullRequestMirror
      const threads = yield* Threads
      const launchedAt = yield* Clock.currentTimeMillis

      const touchedBy = (login: string) =>
        activity.touchedPullRequests(login).pipe(
          Effect.match({
            onSuccess: (refs): Touched => ({
              touched: new Set(refs.map(referenceKey)),
              problem: null,
            }),
            onFailure: (problem): Touched => ({ touched: new Set(), problem }),
          }),
        )

      const lastSync = yield* SubscriptionRef.make<LastSync>({ failures: new Map(), problem: null })

      const pace = yield* SubscriptionRef.make<Pace>({ watchers: 0, syncedAt: undefined })

      const derive = Effect.gen(function* () {
        const followed = yield* repositories.list()
        const { failures, problem } = yield* SubscriptionRef.get(lastSync)

        if (followed.length === 0) return Listed.make({ listings: noListings, problem })

        const mirror = yield* pullRequests.saved

        if (
          mirror === undefined ||
          !followed.some(
            (repository) =>
              failures.has(repositoryKey(repository)) || mirrorOf(mirror, repository) !== undefined,
          )
        ) {
          return problem === null ? null : ListFailed.make({ problem })
        }

        const touched = yield* touchedBy(mirror.viewer)

        return Listed.make({
          listings: listingsOf(
            classify(mirror, followed, viewerOf(mirror, mirror.viewer, touched.touched)),
            touched,
            failures,
          ),
          problem,
        })
      }).pipe(
        Effect.catchTag("SettingsError", (problem) => Effect.succeed(ListFailed.make({ problem }))),
      )

      const listed = Effect.map(derive, (latest) =>
        Predicate.isTagged(latest, "Listed") ? latest.listings : noListings,
      )

      const list = Effect.fn("PullRequestLists.list")((only?: FollowedRepository) =>
        listsLock.step(listsKey, {
          check: Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis

            if (only === undefined)
              yield* SubscriptionRef.update(pace, (current) => ({
                ...current,
                syncedAt: startedAt,
              }))

            const tracked = yield* trackedRepositories.list

            if (tracked.length === 0) return { kind: "empty" as const }

            const { login } = yield* github.viewer
            const touched = yield* touchedBy(login)

            const { failures, read } = yield* pullRequests.sync(
              login,
              tracked,
              (synced) =>
                shownIn(classify(synced, tracked, viewerOf(synced, login, touched.touched))),
              only,
            )

            return { kind: "synced" as const, failures, read }
          }).pipe(
            Effect.tapError((problem) =>
              SubscriptionRef.update(lastSync, ({ failures }) => ({ failures, problem })).pipe(
                Effect.andThen(pullRequests.forgetMergeConflicts),
              ),
            ),
          ),
          save: (prepared) =>
            holdingLists(
              Effect.gen(function* () {
                if (prepared.kind === "empty") yield* pullRequests.forgetRepositories

                return prepared
              }),
            ),
          apply: (prepared) =>
            holdingLists(
              SubscriptionRef.update(lastSync, (before) => ({
                failures:
                  prepared.kind === "empty"
                    ? new Map()
                    : new Map([
                        ...[...before.failures].filter(([key]) => !prepared.read.has(key)),
                        ...prepared.failures,
                      ]),
                problem: null,
              })).pipe(Effect.andThen(listed)),
            ),
        }),
      )

      const refresh = (only?: FollowedRepository) =>
        list(only).pipe(
          Effect.provideService(BackgroundGitHubRequest, true),
          withUnit(
            only === undefined ? "PullRequestLists.refresh" : "PullRequestLists.refreshRepository",
          ),
          Effect.catch((error) => warn("Couldn't refresh the PR lists", error)),
        )

      const dueAt = ({ watchers, syncedAt }: Pace) =>
        watchers > 0
          ? (syncedAt ?? STALE) + Duration.toMillis(WATCHED_EVERY)
          : (syncedAt ?? launchedAt) + Duration.toMillis(UNWATCHED_EVERY)

      const repositoryRefreshes = new Map<
        string,
        { pending: boolean; readonly done: Deferred.Deferred<void> }
      >()

      const refreshRepository = (repository: FollowedRepository) =>
        Effect.suspend(() => {
          const key = repositoryKey(repository)
          const current = repositoryRefreshes.get(key)

          if (current !== undefined) {
            current.pending = true

            return Deferred.await(current.done)
          }

          const burst = { pending: false, done: Deferred.makeUnsafe<void>() }
          repositoryRefreshes.set(key, burst)

          return Effect.gen(function* () {
            while (true) {
              yield* Effect.sync(() => {
                burst.pending = false
              })
              yield* threads.whenNamed

              const outcome = yield* Effect.raceFirst(
                refresh(repository).pipe(Effect.as("refreshed" as const)),
                threads.whenNaming.pipe(Effect.as("naming" as const)),
              )

              if (outcome === "naming") {
                burst.pending = true
                continue
              }

              const finished = yield* Effect.sync(() => {
                if (burst.pending) return false

                repositoryRefreshes.delete(key)

                return true
              })

              if (finished) return
            }
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (repositoryRefreshes.get(key) === burst) repositoryRefreshes.delete(key)
              }).pipe(Effect.andThen(Deferred.succeed(burst.done, undefined))),
            ),
          )
        })

      const refreshSoon = SubscriptionRef.update(pace, (current) => ({
        ...current,
        syncedAt: STALE,
      }))

      yield* repositories.changes.pipe(
        Stream.drop(1),
        Stream.runForEach(() => refreshSoon),
        Effect.forkScoped,
      )

      yield* SubscriptionRef.changes(pace).pipe(
        Stream.switchMap((current) =>
          Stream.fromEffect(
            Effect.gen(function* () {
              const wait = dueAt(current) - (yield* Clock.currentTimeMillis)

              if (wait > 0) yield* Effect.sleep(Duration.millis(wait))
            }),
          ),
        ),
        Stream.runForEach(() => refresh()),
        Effect.forkScoped,
      )

      const watching = (change: number) =>
        SubscriptionRef.update(pace, (current) => ({
          ...current,
          watchers: current.watchers + change,
        }))

      return PullRequestLists.of({
        list,
        failedRefreshes: SubscriptionRef.changes(lastSync).pipe(
          Stream.filter(({ problem }) => problem !== null),
        ),
        refreshSoon,
        refreshRepository,
        watch: () =>
          Stream.zipLatestAll(
            pullRequests.changes,
            activity.changes,
            repositories.changes,
            SubscriptionRef.changes(lastSync),
          ).pipe(
            Stream.mapEffect(() => derive),
            Stream.filter(Predicate.isNotNull),
            Stream.onStart(watching(1)),
            Stream.ensuring(watching(-1)),
          ),
      })
    }),
  )
}
