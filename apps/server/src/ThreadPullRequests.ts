import {
  type PullRequestRef,
  type Thread,
  ThreadPullRequest,
  PullRequestOpen,
  referenceKey,
  repositoryKey,
} from "@glass/contracts"
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import type { Branch, EndedPullRequest } from "./github/branchPullRequests"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { Threads } from "./Threads"
import { SwarmStore } from "./SwarmStore"
import { PullRequestLists } from "./PullRequestLists"
import { type Mirror, mirrorOf, PullRequestMirror } from "./PullRequestMirror"
import { Transcripts } from "./Transcripts"
import { annotateUnit, withUnit } from "./wideEvents"
import { warn } from "./diagnosticLog"

export const issueThreadPullRequests = (
  listed: ReadonlyArray<Pick<Thread, "id" | "startedBy" | "issue">>,
  opened: ReadonlyArray<ThreadPullRequest>,
  { leadId, number }: { readonly leadId: string; readonly number: number },
  pullRequest: PullRequestRef,
) => {
  const working = new Set(
    listed.flatMap(({ id, startedBy, issue }) =>
      startedBy === leadId && issue === number ? [id] : [],
    ),
  )

  return opened.filter(
    ({ threadId, ref }) => working.has(threadId) && referenceKey(ref) === referenceKey(pullRequest),
  )
}

const sameList = Schema.toEquivalence(Schema.Array(ThreadPullRequest))

type Ended = ReadonlyMap<string, EndedPullRequest>

const branchKey = ({ repository, branch }: Branch) => `${repositoryKey(repository)}#${branch}`

const branchOf = ({ repository, branch }: Thread): Branch | undefined =>
  branch === null ? undefined : { repository, branch }

const openPullRequestOf = (mirror: Mirror, { repository, branch }: Branch) =>
  mirrorOf(mirror, repository)?.pullRequests.find((pr) => pr.headBranch === branch)

export const pullRequestsOpenedBy = (threads: ReadonlyArray<Thread>, mirror: Mirror | undefined) =>
  threads.flatMap((thread) => {
    if (thread.swarmId !== null) return []
    const branch = branchOf(thread)

    const open =
      mirror === undefined || branch === undefined ? undefined : openPullRequestOf(mirror, branch)

    return open !== undefined && DateTime.isGreaterThanOrEqualTo(open.createdAt, thread.createdAt)
      ? [{ threadId: thread.id, pullRequest: open.ref, openedAt: open.createdAt }]
      : []
  })

interface Lookup extends Branch {
  readonly since: DateTime.Utc
}

interface TrackedThread {
  readonly thread: Thread
  readonly since: DateTime.Utc
}

const endedLookups = (
  threads: ReadonlyArray<TrackedThread>,
  mirror: Mirror | undefined,
): ReadonlyArray<Lookup> => {
  if (mirror === undefined) return []

  const lookups = new Map<string, Lookup>()

  for (const { thread, since } of threads) {
    const branch = branchOf(thread)

    if (
      branch !== undefined &&
      branch.branch !== thread.baseBranch &&
      mirrorOf(mirror, branch.repository) !== undefined &&
      openPullRequestOf(mirror, branch) === undefined
    ) {
      const previous = lookups.get(branchKey(branch))?.since ?? since
      lookups.set(branchKey(branch), { ...branch, since: DateTime.max(since, previous) })
    }
  }

  return [...lookups.values()]
}

const endedSince = (since: DateTime.Utc, ended: EndedPullRequest | undefined) =>
  ended !== undefined && DateTime.isGreaterThanOrEqualTo(ended.createdAt, since) ? ended : undefined

const pullRequestsOf = (
  threads: ReadonlyArray<TrackedThread>,
  mirror: Mirror | undefined,
  ended: Ended,
): ReadonlyArray<ThreadPullRequest> =>
  mirror === undefined
    ? []
    : threads.flatMap(({ thread, since }) => {
        const branch = branchOf(thread)

        if (branch === undefined) return []

        const open = openPullRequestOf(mirror, branch)

        const found =
          open === undefined
            ? endedSince(since, ended.get(branchKey(branch)))
            : { ...open, state: PullRequestOpen.make({ checks: open.checks }) }

        return found === undefined
          ? []
          : [
              new ThreadPullRequest({
                threadId: thread.id,
                ref: found.ref,
                url: found.url,
                title: found.title,
                state: found.state,
              }),
            ]
      })

export class ThreadPullRequests extends Context.Service<
  ThreadPullRequests,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<ThreadPullRequest>>
    readonly forThread: (threadId: string) => Effect.Effect<ThreadPullRequest | undefined>
  }
>()("@glass/server/ThreadPullRequests") {
  static readonly layer = Layer.effect(
    ThreadPullRequests,
    Effect.gen(function* () {
      const threads = yield* Threads
      const swarms = yield* SwarmStore
      const mirror = yield* PullRequestMirror
      const lists = yield* PullRequestLists
      const transcripts = yield* Transcripts
      const github = yield* GitHubClient
      const listed = yield* SubscriptionRef.make<ReadonlyArray<ThreadPullRequest>>([])
      const ended = yield* Ref.make<Ended>(new Map())

      const asked = yield* Ref.make<{ readonly mirrored: Mirror; readonly keys: string } | null>(
        null,
      )

      const afterTurn = (threadId: string) =>
        threads.followBranch(threadId).pipe(
          Effect.flatMap((head) => (Option.isSome(head) ? lists.refreshSoon : Effect.void)),
          Effect.catchCause((cause) => warn("Couldn't read a Thread's branch", cause)),
          withUnit("ThreadPullRequests.afterTurn"),
        )

      yield* (yield* transcripts.subscribeEnded).pipe(
        Stream.mapEffect(afterTurn, { concurrency: "unbounded" }),
        Stream.runDrain,
        Effect.forkScoped,
      )

      const lookUpEnded = Effect.fnUntraced(function* (branches: ReadonlyArray<Lookup>) {
        const known = yield* Ref.get(ended)

        const cached = (lookup: Lookup) => endedSince(lookup.since, known.get(branchKey(lookup)))

        const unknown = branches.filter((branch) => cached(branch) === undefined)
        yield* annotateUnit({ ended_lookups: unknown.length })
        const answers = yield* github.endedBranchPullRequests(unknown)
        const found = new Map(unknown.map((branch, index) => [branchKey(branch), answers[index]]))

        yield* Ref.set(
          ended,
          new Map(
            branches.flatMap((branch) => {
              const key = branchKey(branch)
              const pullRequest = cached(branch) ?? found.get(key)

              return pullRequest == null ? [] : [[key, pullRequest] as const]
            }),
          ),
        )
      })

      const publish = Effect.fnUntraced(function* (
        current: ReadonlyArray<Thread>,
        mirrored: Mirror | undefined,
      ) {
        const created = new Map((yield* swarms.list).map((s) => [s.id, s.createdAt]))

        const tracked = current.map((thread) => ({
          thread,
          since:
            thread.swarmId === null
              ? thread.createdAt
              : (created.get(thread.swarmId) ?? thread.createdAt),
        }))

        const branches = endedLookups(tracked, mirrored)

        const keys = branches
          .map((branch) => `${branchKey(branch)}@${DateTime.formatIso(branch.since)}`)
          .join()

        const last = yield* Ref.get(asked)

        if (mirrored !== undefined && (last?.mirrored !== mirrored || last.keys !== keys)) {
          yield* lookUpEnded(branches).pipe(
            Effect.andThen(Ref.set(asked, { mirrored, keys })),
            Effect.provideService(BackgroundGitHubRequest, true),
            Effect.catch((error) =>
              warn("Couldn't read the Threads' merged and closed PRs", error),
            ),
            withUnit("ThreadPullRequests.lookUpEnded"),
          )
        }

        yield* SubscriptionRef.set(listed, pullRequestsOf(tracked, mirrored, yield* Ref.get(ended)))
      })

      yield* Stream.zipLatest(threads.watch(), mirror.changes).pipe(
        Stream.switchMap(([current, mirrored]) => Stream.fromEffect(publish(current, mirrored))),
        Stream.runDrain,
        Effect.catchCause((cause) => warn("Stopped following the Threads' PRs", cause)),
        Effect.forkScoped,
      )

      return ThreadPullRequests.of({
        watch: () => SubscriptionRef.changes(listed).pipe(Stream.changesWith(sameList)),
        forThread: Effect.fnUntraced(function* (threadId) {
          return (yield* SubscriptionRef.get(listed)).find((pr) => pr.threadId === threadId)
        }),
      })
    }),
  )
}
