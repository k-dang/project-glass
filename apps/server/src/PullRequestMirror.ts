import {
  Checks,
  type ConnectionError,
  FollowedRepository,
  GitHubUnavailable,
  PullRequestRef,
  PullRequestSummary,
  repositoryKey,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Order,
  Schema,
  Stream,
  Ref,
  SubscriptionRef,
} from "effect"
import { join } from "node:path"
import { writeDataFile } from "./dataFiles"
import { EventLog } from "./EventLog"
import { eventsBetween, recorded } from "./gitHubEvents"
import { GitHubClient } from "./github/GitHubClient"
import {
  type Candidate,
  type CandidatesPage,
  type PullRequestObservation,
  SubscribedDetails,
} from "./github/repositoryPullRequests"
import { ServerConfig } from "./ServerConfig"
import { withoutAgentComments } from "./userComments"
import { WriteLock } from "./writeLock"
import { warn } from "./diagnosticLog"

const mirrorLock = WriteLock.keyed("PullRequestMirror.sync")

const mirrorKey = "mirror"

const holdingMirror = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(mirrorLock.held, effect)

const FULL_READ_INTERVAL = Duration.minutes(10)

const CATCH_UP_OVERLAP = Duration.minutes(5)

const CANDIDATE_CONCURRENCY = 4

const MirroredPullRequest = Schema.Struct({
  id: Schema.String,
  ref: PullRequestRef,
  url: Schema.String,
  title: Schema.String,
  author: Schema.String,
  isDraft: Schema.Boolean,
  createdAt: Schema.DateTimeUtcFromString.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("1970-01-01T00:00:00.000Z")),
  ),
  updatedAt: Schema.DateTimeUtcFromString,
  head: Schema.String,
  headBranch: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  baseBranch: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  checks: Checks,
  checksReadFailed: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  detailsReadFailed: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  mergeConflict: Schema.NullOr(Schema.Boolean).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  changesRequested: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  details: Schema.NullOr(SubscribedDetails),
  viewerIsAuthor: Schema.Boolean,
  viewerHasDrafts: Schema.Boolean,
  viewerHasSubmittedReview: Schema.Boolean,
  requestedUsers: Schema.Array(Schema.String),
  requestedTeams: Schema.Array(Schema.String),
})

export type MirroredPullRequest = typeof MirroredPullRequest.Type

export const summaryOf = (pr: MirroredPullRequest) =>
  new PullRequestSummary({
    ref: pr.ref,
    url: pr.url,
    title: pr.title,
    author: pr.author,
    isDraft: pr.isDraft,
    checks: pr.checks,
    updatedAt: pr.updatedAt,
  })

const RepositoryMirror = Schema.Struct({
  repository: FollowedRepository,
  fullyReadAt: Schema.DateTimeUtcFromString,
  syncedAt: Schema.DateTimeUtcFromString,
  pullRequests: Schema.Array(MirroredPullRequest),
})

type RepositoryMirror = typeof RepositoryMirror.Type

const Mirror = Schema.Struct({
  viewer: Schema.String,
  teams: Schema.Array(Schema.String),
  repositories: Schema.Array(RepositoryMirror),
})

export type Mirror = typeof Mirror.Type

const mirrorFile = Schema.fromJsonString(Mirror)

const decodeMirror = Schema.decodeUnknownEffect(mirrorFile)

const encodeMirror = Schema.encodeEffect(mirrorFile)

export const pullRequestsOf = (mirror: Mirror) =>
  mirror.repositories.flatMap(({ pullRequests }) => pullRequests)

export const mirrorOf = (mirror: Mirror, repository: FollowedRepository) =>
  mirror.repositories.find(
    (candidate) => repositoryKey(candidate.repository) === repositoryKey(repository),
  )

export const isRepositoryOf =
  (ref: Pick<PullRequestRef, "owner" | "repo">) => (repository: FollowedRepository) =>
    repositoryKey(repository) === repositoryKey(ref)

export const mirroredRepositoryOf = (mirror: Mirror, pullRequest: PullRequestRef) =>
  mirror.repositories.find(({ repository }) => isRepositoryOf(pullRequest)(repository))

export const mirroredPullRequest = (mirror: Mirror, pullRequest: PullRequestRef) =>
  mirroredRepositoryOf(mirror, pullRequest)?.pullRequests.find(
    ({ ref }) => ref.number === pullRequest.number,
  )

export const leftTheMirror = (mirror: Mirror, pullRequest: PullRequestRef) =>
  mirroredRepositoryOf(mirror, pullRequest) !== undefined &&
  mirroredPullRequest(mirror, pullRequest) === undefined

const knowsMergeConflicts = (mirror: Mirror) =>
  mirror.repositories.some(({ pullRequests }) =>
    pullRequests.some(({ mergeConflict }) => mergeConflict !== null),
  )

const withoutMergeConflicts = (mirror: Mirror): Mirror => ({
  ...mirror,
  repositories: mirror.repositories.map((repository) => ({
    ...repository,
    pullRequests: repository.pullRequests.map((pr) => ({ ...pr, mergeConflict: null })),
  })),
})

const newestFirst = (pullRequests: ReadonlyArray<MirroredPullRequest>) =>
  Arr.sortWith(pullRequests, (pr) => pr.updatedAt, Order.flip(DateTime.Order))

type InDetail = (mirror: Mirror) => Effect.Effect<ReadonlyArray<PullRequestRef>>

interface Synced {
  readonly mirror: Mirror
  readonly failures: ReadonlyMap<string, GitHubUnavailable>
  readonly read: ReadonlySet<string>
}

export class PullRequestMirror extends Context.Service<
  PullRequestMirror,
  {
    readonly saved: Effect.Effect<Mirror | undefined>
    readonly afterSync: Effect.Effect<Mirror | undefined>
    readonly changes: Stream.Stream<Mirror | undefined>
    readonly forgetRepositories: Effect.Effect<void>
    readonly forgetMergeConflicts: Effect.Effect<void>
    readonly readInDetail: (which: InDetail) => Effect.Effect<void>
    readonly sync: (
      viewer: string,
      repositories: ReadonlyArray<FollowedRepository>,
      shown: (mirror: Mirror) => ReadonlyArray<MirroredPullRequest>,
      only?: FollowedRepository,
    ) => Effect.Effect<Synced, ConnectionError>
  }
>()("@glass/server/PullRequestMirror") {
  static readonly layer = Layer.effect(
    PullRequestMirror,
    Effect.gen(function* () {
      const github = yield* GitHubClient
      const fs = yield* FileSystem.FileSystem
      const events = yield* EventLog
      const { dataDirectory } = yield* ServerConfig
      const path = join(dataDirectory, "pull-requests.json")
      const detailed = yield* Ref.make<InDetail>(() => Effect.succeed([]))
      const leaveOutAgentComments = yield* withoutAgentComments

      const loaded = yield* fs.readFileString(path).pipe(
        Effect.flatMap(decodeMirror),
        Effect.map(withoutMergeConflicts),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)),
        Effect.catch((cause) =>
          warn("Couldn't read the saved PR lists", cause).pipe(Effect.as(undefined)),
        ),
      )

      const state = yield* SubscriptionRef.make<Mirror | undefined>(loaded)

      const writeMirrorFile = (mirror: Mirror) =>
        encodeMirror(mirror).pipe(
          Effect.flatMap((json) => writeDataFile(fs, path, json)),
          Effect.catch((error) => warn("Couldn't save the PR lists", error)),
        )

      const allPages = Effect.fnUntraced(function* (
        pageAt: (cursor: string | null) => Effect.Effect<CandidatesPage, ConnectionError>,
      ) {
        const candidates: Array<Candidate> = []
        let cursor: string | null = null

        for (;;) {
          const page: CandidatesPage = yield* pageAt(cursor)
          candidates.push(...page.candidates)

          if (page.nextCursor === null) return candidates

          if (page.nextCursor === cursor) {
            return yield* new GitHubUnavailable({
              message: "GitHub couldn't continue the PR list. Try again.",
            })
          }

          cursor = page.nextCursor
        }
      })

      const mirrored = Effect.fnUntraced(function* (
        { isOpen: _isOpen, reviewRequests, ...fields }: Candidate,
        before: RepositoryMirror | undefined,
      ) {
        const requestedUsers = [...reviewRequests.users]
        const requestedTeams = [...reviewRequests.teams]
        let next = reviewRequests.nextCursor

        while (next !== null) {
          const page = yield* github.reviewRequests(fields.id, next)
          requestedUsers.push(...page.users)
          requestedTeams.push(...page.teams)
          next = page.nextCursor
        }

        const known = before?.pullRequests.find((pr) => pr.id === fields.id)

        return {
          ...fields,
          checks: known?.head === fields.head ? known.checks : "unavailable",
          checksReadFailed: false,
          detailsReadFailed: false,
          mergeConflict: null,
          changesRequested: known?.changesRequested ?? false,
          details: known?.details ?? null,
          requestedUsers,
          requestedTeams,
        } satisfies MirroredPullRequest
      })

      const readAll = Effect.fnUntraced(function* (
        viewer: string,
        repository: FollowedRepository,
        before: RepositoryMirror | undefined,
        now: DateTime.Utc,
      ) {
        const candidates = yield* allPages((cursor) =>
          github.repositoryPullRequests(repository, viewer, cursor),
        )

        return {
          repository,
          fullyReadAt: now,
          syncedAt: now,
          pullRequests: yield* Effect.forEach(
            candidates,
            (candidate) => mirrored(candidate, before),
            { concurrency: CANDIDATE_CONCURRENCY },
          ),
        } satisfies RepositoryMirror
      })

      const catchUp = Effect.fnUntraced(function* (
        viewer: string,
        before: RepositoryMirror,
        now: DateTime.Utc,
      ) {
        const since = DateTime.subtractDuration(before.syncedAt, CATCH_UP_OVERLAP)

        const changed = yield* allPages((cursor) =>
          github.pullRequestsUpdatedSince(before.repository, since, viewer, cursor),
        )

        const changedIds = new Set(changed.map((candidate) => candidate.id))

        const updated = yield* Effect.forEach(
          changed.filter((candidate) => candidate.isOpen),
          (candidate) => mirrored(candidate, before),
          { concurrency: CANDIDATE_CONCURRENCY },
        )

        return {
          ...before,
          syncedAt: now,
          pullRequests: newestFirst([
            ...updated,
            ...before.pullRequests.filter((pr) => !changedIds.has(pr.id)),
          ]),
        } satisfies RepositoryMirror
      })

      const subscribedIn = (mirror: Mirror) =>
        Ref.get(detailed).pipe(
          Effect.flatMap((which) => which(mirror)),
          Effect.map((pullRequests) => [
            ...new Map(
              pullRequests.flatMap((pullRequest) => {
                const pr = mirroredPullRequest(mirror, pullRequest)

                return pr === undefined ? [] : [[pr.id, pr] as const]
              }),
            ).values(),
          ]),
        )

      const latestSubscribed = (pullRequests: ReadonlyArray<MirroredPullRequest>) =>
        github
          .subscribedPullRequests(pullRequests.map((pr) => pr.id))
          .pipe(
            Effect.catch((error) =>
              warn("Couldn't read the PRs with a Subscription", error).pipe(
                Effect.as(new Map<string, SubscribedDetails>()),
              ),
            ),
          )

      const withLatestStatus = Effect.fnUntraced(function* (
        mirror: Mirror,
        shown: ReadonlyArray<MirroredPullRequest>,
      ) {
        const subscribed = yield* subscribedIn(mirror)
        const subscribedIds = new Set(subscribed.map((pr) => pr.id))
        const others = shown.filter((pr) => !subscribedIds.has(pr.id))
        const requested = [...others, ...subscribed].map((pr) => pr.id)
        const requestedIds = new Set(requested)

        const latestObservations = github.pullRequestObservations(requested).pipe(
          Effect.tapError((error) => warn("Couldn't read PR states and checks", error)),
          Effect.match({
            onSuccess: (observations) => ({
              observations,
              reason: "GitHub couldn't find one of these PRs, or your login can't see it.",
            }),
            onFailure: (error) => ({
              observations: new Map<string, PullRequestObservation>(),
              reason: error.message,
            }),
          }),
        )

        const [result, ofSubscribed] = yield* Effect.all(
          [latestObservations, latestSubscribed(subscribed)],
          { concurrency: "unbounded" },
        )

        const unread = shown.filter((pr) => !result.observations.has(pr.id))

        const problem = new GitHubUnavailable({
          message: `Checks couldn't refresh. ${result.reason}`,
        })

        return {
          mirror: {
            ...mirror,
            repositories: mirror.repositories.map((repository) => ({
              ...repository,
              pullRequests: repository.pullRequests.flatMap((pr) => {
                const observed = result.observations.get(pr.id)

                if (observed?.isOpen === false) return []

                const read = ofSubscribed.get(pr.id)

                const details =
                  read === undefined
                    ? pr.details
                    : {
                        ...read,
                        mergeConflict: read.mergeConflict ?? pr.details?.mergeConflict ?? null,
                      }

                return [
                  {
                    ...pr,
                    isDraft: observed?.isDraft ?? pr.isDraft,
                    head: observed?.head ?? pr.head,
                    checks: observed?.checks ?? pr.checks,
                    checksReadFailed: observed === undefined && requestedIds.has(pr.id),
                    detailsReadFailed: read === undefined && subscribedIds.has(pr.id),
                    mergeConflict: observed?.mergeConflict ?? null,
                    changesRequested: observed?.changesRequested ?? pr.changesRequested,
                    details: subscribedIds.has(pr.id) ? details : null,
                  },
                ]
              }),
            })),
          } satisfies Mirror,
          failures: new Map(unread.map((pr) => [repositoryKey(pr.ref), problem] as const)),
        }
      })

      const sync = Effect.fn("PullRequestMirror.sync")(
        (
          viewer: string,
          tracked: ReadonlyArray<FollowedRepository>,
          shown: (mirror: Mirror) => ReadonlyArray<MirroredPullRequest>,
          only?: FollowedRepository,
        ) =>
          mirrorLock.step(mirrorKey, {
            check: Effect.gen(function* () {
              const now = yield* DateTime.now
              const current = yield* SubscriptionRef.get(state)

              const previous =
                current?.viewer.toLowerCase() === viewer.toLowerCase() ? current : undefined

              const isDue = (repository: FollowedRepository) =>
                only === undefined ||
                previous === undefined ||
                repositoryKey(repository) === repositoryKey(only)

              const due = tracked.filter(isDue)

              const plans = due.map((repository) => {
                const before = previous === undefined ? undefined : mirrorOf(previous, repository)

                const full =
                  before === undefined ||
                  Duration.isGreaterThanOrEqualTo(
                    DateTime.distance(before.fullyReadAt, now),
                    FULL_READ_INTERVAL,
                  )

                return {
                  repository,
                  before,
                  full,
                  read:
                    before === undefined || full
                      ? readAll(viewer, repository, before, now)
                      : only === undefined
                        ? catchUp(viewer, before, now)
                        : readAll(viewer, repository, before, now).pipe(
                            Effect.map((read) => ({ ...read, fullyReadAt: before.fullyReadAt })),
                          ),
                }
              })

              const repositories = Effect.forEach(
                plans,
                ({ repository, before, read }) =>
                  read.pipe(
                    Effect.map((mirror) => ({ repository, mirror, failure: undefined })),
                    Effect.catchTag("GitHubUnavailable", (failure) =>
                      Effect.succeed({ repository, mirror: before, failure }),
                    ),
                  ),
                { concurrency: 4 },
              )

              const teams =
                previous === undefined || plans.some(({ full }) => full)
                  ? Effect.map(github.viewerTeams, (memberships) => [...memberships])
                  : Effect.succeed(previous.teams)

              const [results, memberships] = yield* Effect.all([repositories, teams], {
                concurrency: "unbounded",
              })

              const synced: Mirror = {
                viewer,
                teams: memberships,
                repositories: results.flatMap((result) =>
                  result.mirror === undefined ? [] : [result.mirror],
                ),
              }

              const { mirror, failures } = yield* withLatestStatus(synced, shown(synced))

              const happened = yield* leaveOutAgentComments(
                eventsBetween(previous, mirror),
                (pullRequest) => mirroredPullRequest(mirror, pullRequest)?.headBranch ?? null,
              )

              const unread = tracked.flatMap((repository) =>
                previous === undefined || isDue(repository)
                  ? []
                  : (mirrorOf(previous, repository) ?? []),
              )

              return {
                mirror: { ...mirror, repositories: [...unread, ...mirror.repositories] },
                read: new Set(due.map(repositoryKey)),
                recordedEvents: recorded(happened),
                failures: new Map([
                  ...failures,
                  ...results.flatMap(({ repository, failure }) =>
                    failure === undefined ? [] : [[repositoryKey(repository), failure] as const],
                  ),
                ]),
              }
            }),
            save: ({ mirror, recordedEvents }) =>
              holdingMirror(
                events
                  .record("github", recordedEvents)
                  .pipe(Effect.andThen(writeMirrorFile(mirror))),
              ),
            apply: ({ mirror, failures, read }) =>
              holdingMirror(
                SubscriptionRef.set(state, mirror).pipe(
                  Effect.as({ mirror, failures, read } satisfies Synced),
                ),
              ),
          }),
      )

      const forgetRepositories = mirrorLock.step(mirrorKey, {
        check: SubscriptionRef.get(state),
        save: (current) =>
          holdingMirror(
            current !== undefined && current.repositories.length > 0
              ? writeMirrorFile({ ...current, repositories: [] }).pipe(Effect.as(current))
              : Effect.succeed(current),
          ),
        apply: (current) =>
          holdingMirror(
            current !== undefined && current.repositories.length > 0
              ? SubscriptionRef.set(state, { ...current, repositories: [] })
              : Effect.void,
          ),
      })

      const forgetMergeConflicts = mirrorLock.step(mirrorKey, {
        check: SubscriptionRef.get(state),
        save: Effect.succeed,
        apply: (current) =>
          holdingMirror(
            current !== undefined && knowsMergeConflicts(current)
              ? SubscriptionRef.set(state, withoutMergeConflicts(current))
              : Effect.void,
          ),
      })

      return PullRequestMirror.of({
        saved: SubscriptionRef.get(state),
        afterSync: mirrorLock.exclusive(mirrorKey, SubscriptionRef.get(state)),
        changes: SubscriptionRef.changes(state),
        forgetRepositories,
        forgetMergeConflicts,
        readInDetail: (which) => Ref.set(detailed, which),
        sync,
      })
    }),
  )
}
