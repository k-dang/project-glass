import {
  defaultSubscriptionKinds,
  isStartedByLead,
  type OpenPullRequestChecks,
  PullRequestEnded,
  PullRequestOpen,
  PullRequestRef,
  PullRequestSubject,
  referenceKey,
  repositoryKey,
  githubCheckoutOf,
  sameReference,
  type Thread,
  type ThreadError,
  ThreadPullRequest,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import type { Branch, EndedPullRequest } from "./github/branchPullRequests"
import { GitHubClient } from "./github/GitHubClient"
import type { MergedPullRequest } from "./github/merging"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { Threads } from "./Threads"
import { PullRequestLists } from "./PullRequestLists"
import {
  leftTheMirror,
  type Mirror,
  type MirroredPullRequest,
  mirroredPullRequest,
  mirrorOf,
  PullRequestMirror,
} from "./PullRequestMirror"
import { Subscriptions } from "./Subscriptions"
import { Transcripts } from "./Transcripts"
import { annotateUnit, withUnit } from "./wideEvents"
import { WriteLock } from "./writeLock"
import { warn } from "./diagnosticLog"

const SavedPullRequest = Schema.Struct({
  threadId: Schema.String,
  ref: PullRequestRef,
  branch: Schema.String,
  url: Schema.String,
  title: Schema.String,
  openedAt: Schema.DateTimeUtcFromString,
  ended: Schema.NullOr(PullRequestEnded),
})

type SavedPullRequest = typeof SavedPullRequest.Type

const StoredPullRequest = Schema.Struct({
  ...Struct.omit(SavedPullRequest.fields, ["ref", "ended"]),
  ...PullRequestRef.fields,
  ended: Schema.NullOr(Schema.fromJsonString(PullRequestEnded)),
})

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredPullRequest))

const encodeEnded = Schema.encodeSync(Schema.fromJsonString(PullRequestEnded))

const sameSaved = Schema.toEquivalence(SavedPullRequest)

const sameList = Schema.toEquivalence(Schema.Array(ThreadPullRequest))

const SUBSCRIBED_NOTE =
  "Glass turned this Subscription on because a Lead started this Thread and the Thread opened this PR: look after your own PR, and never merge it."

const savedLock = WriteLock.single("ThreadPullRequests.save")

type Visited = ReadonlyMap<string, ReadonlyArray<string>>

type Saved = ReadonlyMap<string, SavedPullRequest>

type Ended = ReadonlyMap<string, ReadonlyArray<EndedPullRequest>>

const branchKey = ({ repository, branch }: Branch) => `${repositoryKey(repository)}#${branch}`

export const threadPullRequestKey = ({
  threadId,
  ref,
}: Pick<SavedPullRequest, "threadId" | "ref">) => `${threadId}:${referenceKey(ref)}`

const byKey = (pullRequests: ReadonlyArray<SavedPullRequest>): Saved =>
  new Map(pullRequests.map((pullRequest) => [threadPullRequestKey(pullRequest), pullRequest]))

const branchesOf = (
  thread: Thread,
  visited: Visited,
  known: ReadonlyArray<SavedPullRequest>,
): ReadonlyArray<Branch> => {
  const checkout = githubCheckoutOf(thread)

  return checkout === null
    ? []
    : Arr.dedupe([
        ...(thread.branch === null ? [] : [thread.branch]),
        ...(visited.get(thread.id) ?? []),
        ...known.map((pullRequest) => pullRequest.branch),
      ])
        .filter((name) => name !== checkout.baseBranch)
        .map((name) => ({ repository: checkout.repository, branch: name }))
}

const isMerged = ({ ended }: SavedPullRequest) =>
  ended !== null && Predicate.isTagged(ended, "Merged")

const byThread = (saved: Saved) => Arr.groupBy(saved.values(), ({ threadId }) => threadId)

const openOn = (mirror: Mirror, { repository, branch }: Branch) =>
  mirrorOf(mirror, repository)?.pullRequests.find((pr) => pr.headBranch === branch)

interface Lookup extends Branch {
  readonly threadId: string
}

const lookupKey = (lookup: Lookup) => `${lookup.threadId}:${branchKey(lookup)}`

const endedLookups = (
  threads: ReadonlyArray<Thread>,
  visited: Visited,
  mirror: Mirror,
  saved: Saved,
): ReadonlyArray<Lookup> => {
  const savedOf = byThread(saved)

  return threads
    .filter((thread) => {
      const checkout = githubCheckoutOf(thread)

      return checkout !== null && mirrorOf(mirror, checkout.repository) !== undefined
    })
    .flatMap((thread) => {
      const ofThread = savedOf[thread.id] ?? []

      return branchesOf(thread, visited, ofThread)
        .filter((branch) => {
          const known = ofThread.filter((pullRequest) => pullRequest.branch === branch.branch)

          return (
            known.length === 0 ||
            branch.branch === thread.branch ||
            known.some(({ ref, ended }) => ended === null && leftTheMirror(mirror, ref))
          )
        })
        .map((branch) => ({ ...branch, threadId: thread.id }))
    })
}

const pullRequestsToSave = (
  threads: ReadonlyArray<Thread>,
  visited: Visited,
  mirror: Mirror,
  ended: Ended,
  saved: Saved,
): ReadonlyArray<SavedPullRequest> => {
  const savedOf = byThread(saved)

  return threads
    .flatMap((thread) =>
      branchesOf(thread, visited, savedOf[thread.id] ?? []).flatMap((branch) => {
        const open = openOn(mirror, branch)

        const found = [
          ...(ended.get(branchKey(branch)) ?? []),
          ...(open === undefined ? [] : [{ ...open, state: null }]),
        ]

        return found.flatMap(({ ref, url, title, createdAt, viewerIsAuthor, state }) =>
          viewerIsAuthor && DateTime.isGreaterThanOrEqualTo(createdAt, thread.createdAt)
            ? {
                threadId: thread.id,
                ref,
                branch: branch.branch,
                url,
                title,
                openedAt: createdAt,
                ended: state,
              }
            : [],
        )
      }),
    )
    .filter((pullRequest) => {
      const before = saved.get(threadPullRequestKey(pullRequest))

      if (before === undefined) return true

      const staleOpen = pullRequest.ended === null && isMerged(before)

      return !staleOpen && !sameSaved(before, pullRequest)
    })
}

const openedByLeadThreads = (
  threads: ReadonlyArray<Thread>,
  found: ReadonlyArray<SavedPullRequest>,
  before: Saved,
): ReadonlyArray<SavedPullRequest> => {
  if (found.length === 0) return []

  const known = new Set([...before.values()].map(({ ref }) => referenceKey(ref)))

  return Arr.dedupeWith(
    found.filter(({ ref }) => !known.has(referenceKey(ref))),
    (a, b) => sameReference(a.ref, b.ref),
  ).filter(
    ({ threadId, ended }) =>
      ended === null &&
      threads.some((thread) => thread.id === threadId && isStartedByLead(thread, threads)),
  )
}

const openState = (pr: MirroredPullRequest | undefined) =>
  PullRequestOpen.make({
    head: pr?.head ?? null,
    checks: pr?.checks ?? "unavailable",
    isDraft: pr?.isDraft ?? false,
    mergeConflict: pr?.mergeConflict ?? null,
    changesRequested: pr?.changesRequested ?? false,
  })

const listOf = (
  threads: ReadonlyArray<Thread>,
  mirror: Mirror | undefined,
  saved: Saved,
  beforeLookUp?: Mirror,
): ReadonlyArray<ThreadPullRequest> => {
  const savedOf = byThread(saved)

  return threads.flatMap((thread) => {
    const { id: threadId, branch } = thread
    const checkout = githubCheckoutOf(thread)

    const kept = (savedOf[threadId] ?? []).map(({ ref, url, title, openedAt, ended }) => {
      const open =
        (mirror && mirroredPullRequest(mirror, ref)) ??
        (beforeLookUp && mirroredPullRequest(beforeLookUp, ref))

      return {
        ref,
        url,
        title,
        openedAt,
        state: ended ?? openState(open),
      }
    })

    const current =
      mirror === undefined || checkout === null || branch === null
        ? undefined
        : openOn(mirror, { repository: checkout.repository, branch })

    const passing =
      current === undefined || saved.has(threadPullRequestKey({ threadId, ref: current.ref }))
        ? []
        : [
            {
              ...current,
              openedAt: current.createdAt,
              state: openState(current),
            },
          ]

    return Arr.sortWith([...kept, ...passing], ({ openedAt }) => openedAt, DateTime.Order).map(
      ({ ref, url, title, state }) => new ThreadPullRequest({ threadId, ref, url, title, state }),
    )
  })
}

export interface OpenPullRequests {
  readonly open: ReadonlyArray<OpenPullRequestChecks>
  readonly withoutDetails: ReadonlyArray<PullRequestRef>
  readonly readAt: DateTime.Utc | null
}

export class ThreadPullRequests extends Context.Service<
  ThreadPullRequests,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<ThreadPullRequest>>
    readonly ofThread: (threadId: string) => Effect.Effect<ReadonlyArray<ThreadPullRequest>>
    readonly openOf: (thread: Thread) => Effect.Effect<OpenPullRequests | null>
    readonly refreshes: Stream.Stream<unknown>
    readonly recordMerged: (
      merged: MergedPullRequest,
    ) => Effect.Effect<void, SqlError.SqlError | ThreadError>
  }
>()("@glass/server/ThreadPullRequests") {
  static readonly layer = Layer.effect(
    ThreadPullRequests,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const threads = yield* Threads
      const mirror = yield* PullRequestMirror
      const lists = yield* PullRequestLists
      const transcripts = yield* Transcripts
      const github = yield* GitHubClient
      const subscriptions = yield* Subscriptions

      const stored = yield* sql`
        SELECT thread_id AS threadId, owner, repo, number, branch, url, title,
          opened_at AS openedAt, ended
        FROM thread_pull_request
      `.pipe(Effect.flatMap(decodeStored), Effect.orDie)

      const saved = yield* Ref.make(
        byKey(
          stored.map(({ owner, repo, number, ...pullRequest }) => ({
            ...pullRequest,
            ref: new PullRequestRef({ owner, repo, number }),
          })),
        ),
      )

      const listFrom = (
        current: ReadonlyArray<Thread>,
        mirrored: Mirror | undefined,
        beforeLookUp?: Mirror,
      ) =>
        Ref.get(saved).pipe(Effect.map((ended) => listOf(current, mirrored, ended, beforeLookUp)))

      const atStart = yield* threads.watch().pipe(Stream.runHead, Effect.orDie)

      const savedMirror = yield* mirror.saved

      const listed = yield* SubscriptionRef.make({
        pullRequests: yield* listFrom(
          Option.getOrElse(atStart, () => []),
          savedMirror,
        ),
        mirrored: savedMirror,
      })

      const asked = yield* Ref.make<{
        readonly mirrored: Mirror
        readonly keys: ReadonlySet<string>
      } | null>(null)

      const afterTurn = (endedIn: string) =>
        Effect.gen(function* () {
          const threadId = yield* threads.workThreadOf(endedIn)

          if (!(yield* threads.followBranch(threadId))) return

          const current = Option.getOrElse(yield* Stream.runHead(threads.watch()), () => [])
          const thread = current.find(({ id }) => id === threadId)
          const checkout = thread === undefined ? null : githubCheckoutOf(thread)

          if (checkout !== null) yield* lists.refreshRepository(checkout.repository)
        }).pipe(
          Effect.catchCause((cause) => warn("Couldn't refresh a Thread's PRs", cause)),
          withUnit("ThreadPullRequests.afterTurn"),
        )

      yield* (yield* transcripts.subscribeEnded).pipe(
        Stream.mapEffect(afterTurn, { concurrency: "unbounded" }),
        Stream.runDrain,
        Effect.forkScoped,
      )

      const lookUpEnded = Effect.fnUntraced(function* (lookups: ReadonlyArray<Lookup>) {
        const branches = Arr.dedupeWith(lookups, (a, b) => branchKey(a) === branchKey(b))
        yield* annotateUnit({ ended_lookups: branches.length })
        const answers = yield* github.endedBranchPullRequests(branches)

        return new Map(branches.map((branch, index) => [branchKey(branch), answers[index] ?? []]))
      })

      const insert = ({
        threadId,
        ref,
        branch,
        url,
        title,
        openedAt,
        ended: end,
      }: SavedPullRequest) => sql`
        INSERT INTO thread_pull_request
          (thread_id, owner, repo, number, branch, url, title, opened_at, ended)
        SELECT id, ${ref.owner}, ${ref.repo}, ${ref.number}, ${branch}, ${url}, ${title},
          ${DateTime.formatIso(openedAt)}, ${end === null ? null : encodeEnded(end)}
        FROM thread WHERE id = ${threadId}
        ON CONFLICT DO UPDATE
        SET branch = excluded.branch, url = excluded.url, title = excluded.title,
          ended = excluded.ended
        RETURNING thread_id
      `

      const subscribe = ({ threadId, ref, openedAt }: SavedPullRequest) =>
        subscriptions.follow(threadId, {
          subject: PullRequestSubject.make({ pullRequest: ref }),
          kinds: defaultSubscriptionKinds,
          note: SUBSCRIBED_NOTE,
          since: openedAt,
        })

      const save = (
        threadsNow: ReadonlyArray<Thread>,
        toSave: (before: Saved) => ReadonlyArray<SavedPullRequest>,
      ) =>
        savedLock.step({
          check: Ref.get(saved).pipe(
            Effect.map((before) => {
              const found = toSave(before)

              return { found, toFollow: openedByLeadThreads(threadsNow, found, before) }
            }),
          ),
          save: ({ found, toFollow }) =>
            Effect.when(
              sql.withTransaction(
                Effect.forEach(
                  found,
                  (pullRequest) =>
                    insert(pullRequest).pipe(
                      Effect.flatMap((rows) =>
                        rows.length > 0 && toFollow.includes(pullRequest)
                          ? subscribe(pullRequest)
                          : Effect.void,
                      ),
                    ),
                  { concurrency: 1, discard: true },
                ),
              ),
              Effect.succeed(found.length > 0),
            ),
          apply: ({ found, toFollow }) =>
            savedLock.held.pipe(
              Effect.andThen(
                found.length === 0
                  ? Effect.void
                  : Ref.update(saved, (before): Saved => new Map([...before, ...byKey(found)])),
              ),
              Effect.andThen(toFollow.length === 0 ? Effect.void : lists.refreshSoon),
              Effect.as(found.length > 0),
            ),
        })

      const publish = Effect.fnUntraced(function* (
        current: ReadonlyArray<Thread>,
        visited: Visited,
        mirrored: Mirror | undefined,
      ) {
        if (mirrored !== undefined) {
          const last = yield* Ref.get(asked)
          const askedBefore = last?.mirrored === mirrored ? last.keys : new Set<string>()

          const lookups = endedLookups(current, visited, mirrored, yield* Ref.get(saved)).filter(
            (lookup) => !askedBefore.has(lookupKey(lookup)),
          )

          const saveWith = (ended: Ended) =>
            save(current, (before) => pullRequestsToSave(current, visited, mirrored, ended, before))

          if (lookups.length > 0)
            yield* Effect.gen(function* () {
              yield* saveWith(new Map())
              const before = yield* SubscriptionRef.get(listed)

              yield* SubscriptionRef.set(listed, {
                ...before,
                pullRequests: yield* listFrom(current, mirrored, before.mirrored),
              })
            }).pipe(Effect.catch((error) => warn("Couldn't save the Threads' PRs", error)))

          const ended =
            lookups.length === 0
              ? new Map()
              : yield* lookUpEnded(lookups).pipe(
                  Effect.provideService(BackgroundGitHubRequest, true),
                  Effect.catch((error) =>
                    warn("Couldn't read the Threads' merged and closed PRs", error).pipe(
                      Effect.as(null),
                    ),
                  ),
                  withUnit("ThreadPullRequests.lookUpEnded"),
                )

          const keys = new Set([...askedBefore, ...lookups.map(lookupKey)])

          yield* saveWith(ended ?? new Map()).pipe(
            Effect.andThen(ended === null ? Effect.void : Ref.set(asked, { mirrored, keys })),
            Effect.catch((error) => warn("Couldn't save the Threads' PRs", error)),
          )
        }

        yield* SubscriptionRef.set(listed, {
          pullRequests: yield* listFrom(current, mirrored),
          mirrored,
        })
      })

      const merges = yield* SubscriptionRef.make(0)

      const recordMerged = Effect.fn("ThreadPullRequests.recordMerged")(function* ({
        ref,
        state,
      }: MergedPullRequest) {
        const changed = yield* save([], (before) =>
          [...before.values()].flatMap((pullRequest) =>
            sameReference(pullRequest.ref, ref) && !isMerged(pullRequest)
              ? [{ ...pullRequest, ended: state }]
              : [],
          ),
        )

        if (changed) yield* SubscriptionRef.update(merges, (count) => count + 1)
      })

      yield* Stream.zipLatestAll(
        threads.watch(),
        threads.visitedBranches(),
        mirror.changes,
        SubscriptionRef.changes(merges),
      ).pipe(
        Stream.switchMap(([current, visited, mirrored]) =>
          Stream.fromEffect(publish(current, visited, mirrored)),
        ),
        Stream.runDrain,
        Effect.catchCause((cause) => warn("Stopped following the Threads' PRs", cause)),
        Effect.forkScoped,
      )

      const openOf = Effect.fnUntraced(function* (thread: Thread) {
        const checkout = githubCheckoutOf(thread)

        if (checkout === null) return null

        const { pullRequests, mirrored } = yield* SubscriptionRef.get(listed)

        const open = pullRequests.flatMap(({ threadId, ref, state }) =>
          threadId === thread.id && Predicate.isTagged(state, "Open")
            ? [{ pullRequest: ref, head: state.head, checks: state.checks }]
            : [],
        )

        const mirroredOpen =
          mirrored === undefined
            ? []
            : open.flatMap(({ pullRequest }) => mirroredPullRequest(mirrored, pullRequest) ?? [])

        const checksRead =
          mirrored !== undefined && !mirroredOpen.some(({ checksReadFailed }) => checksReadFailed)

        return {
          open,
          withoutDetails: mirroredOpen.flatMap(({ ref, details, detailsReadFailed }) =>
            details === null || detailsReadFailed ? [ref] : [],
          ),
          readAt: checksRead ? (mirrorOf(mirrored, checkout.repository)?.syncedAt ?? null) : null,
        }
      })

      return ThreadPullRequests.of({
        recordMerged,
        openOf,
        refreshes: SubscriptionRef.changes(listed).pipe(
          Stream.changesWith((a, b) => a.mirrored === b.mirrored),
          Stream.merge(lists.failedRefreshes),
        ),
        watch: () =>
          SubscriptionRef.changes(listed).pipe(
            Stream.map(({ pullRequests }) => pullRequests),
            Stream.changesWith(sameList),
          ),
        ofThread: (threadId) =>
          SubscriptionRef.get(listed).pipe(
            Effect.map(({ pullRequests }) => pullRequests.filter((pr) => pr.threadId === threadId)),
          ),
      })
    }),
  )
}
