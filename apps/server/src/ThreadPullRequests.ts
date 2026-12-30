import {
  PullRequestEnded,
  PullRequestOpen,
  PullRequestRef,
  referenceKey,
  repositoryKey,
  githubCheckoutOf,
  sameReference,
  type Thread,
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
import type { Branch, EndedPullRequest, OpenPullRequest } from "./github/branchPullRequests"
import { GitHubClient } from "./github/GitHubClient"
import type { MergedPullRequest } from "./github/merging"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { type IssuePullRequest, Issues } from "./Issues"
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

const changedSince = (
  mirror: Mirror | undefined,
  { repository, branch }: Branch,
  open: ReadonlyArray<OpenPullRequest>,
) => {
  const mirrored = mirror === undefined ? undefined : mirrorOf(mirror, repository)
  const known = (mirrored?.pullRequests ?? []).filter((pr) => pr.headBranch === branch)

  return (
    known.length !== open.length ||
    open.some(
      ({ number, updatedAt }) =>
        !known.some(
          (pr) => pr.ref.number === number && DateTime.Equivalence(pr.updatedAt, updatedAt),
        ),
    )
  )
}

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

const issuePullRequests = (
  threads: ReadonlyArray<Thread>,
  found: ReadonlyArray<ThreadPullRequest>,
): ReadonlyArray<IssuePullRequest> => {
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]))

  return found.flatMap(({ threadId, ref, state }) => {
    const { startedBy = null, issue = null } = threadsById.get(threadId) ?? {}

    return startedBy === null || issue === null
      ? []
      : [{ leadId: startedBy, number: issue, pullRequest: ref, state }]
  })
}

export class ThreadPullRequests extends Context.Service<
  ThreadPullRequests,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<ThreadPullRequest>>
    readonly ofThread: (threadId: string) => Effect.Effect<ReadonlyArray<ThreadPullRequest>>
    readonly recordMerged: (merged: MergedPullRequest) => Effect.Effect<void, SqlError.SqlError>
  }
>()("@glass/server/ThreadPullRequests") {
  static readonly layer = Layer.effect(
    ThreadPullRequests,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const threads = yield* Threads
      const issues = yield* Issues
      const mirror = yield* PullRequestMirror
      const lists = yield* PullRequestLists
      const transcripts = yield* Transcripts
      const github = yield* GitHubClient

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

      const listOnceIssuesFollow = Effect.fnUntraced(function* (
        current: ReadonlyArray<Thread>,
        mirrored: Mirror | undefined,
        beforeLookUp?: Mirror,
      ) {
        const found = listOf(current, mirrored, yield* Ref.get(saved), beforeLookUp)
        yield* issues.followPullRequests(issuePullRequests(current, found))

        return found
      })

      const atStart = yield* threads.watch().pipe(Stream.runHead, Effect.orDie)

      const listedFrom = yield* Ref.make(yield* mirror.saved)

      const listed = yield* listOnceIssuesFollow(
        Option.getOrElse(atStart, () => []),
        yield* Ref.get(listedFrom),
      ).pipe(Effect.orDie, Effect.flatMap(SubscriptionRef.make))

      const asked = yield* Ref.make<{
        readonly mirrored: Mirror
        readonly keys: ReadonlySet<string>
      } | null>(null)

      const afterTurn = (endedIn: string) =>
        Effect.gen(function* () {
          const threadId = yield* threads.workThreadOf(endedIn)

          if (Option.isNone(yield* threads.followBranch(threadId))) return

          const latest = yield* Stream.zipLatest(threads.watch(), threads.visitedBranches()).pipe(
            Stream.runHead,
          )

          if (Option.isNone(latest)) return

          const [current, visited] = latest.value
          const thread = current.find(({ id }) => id === threadId)

          if (thread === undefined) return

          const known = byThread(yield* Ref.get(saved))[threadId] ?? []
          const { branch: checkedOut } = thread
          const checkout = githubCheckoutOf(thread)

          const branches = [
            ...branchesOf(thread, visited, known),
            ...(checkout !== null && checkedOut === checkout.baseBranch
              ? [{ repository: checkout.repository, branch: checkedOut }]
              : []),
          ]

          const open = yield* github.openBranchPullRequests(branches)
          const mirrored = yield* mirror.saved

          const changed = branches.some((branch, index) => {
            const found = open[index] ?? null

            return found !== null && changedSince(mirrored, branch, found)
          })

          if (changed) {
            yield* lists.refreshSoon

            return
          }

          if (mirrored === undefined) return

          const lookups = endedLookups([thread], visited, mirrored, yield* Ref.get(saved))

          if (lookups.length === 0) return

          const ended = yield* lookUpEnded(lookups)

          yield* saveEnded((before) =>
            pullRequestsToSave([thread], visited, mirrored, ended, before).filter(
              (pullRequest) => pullRequest.ended !== null,
            ),
          )
        }).pipe(
          Effect.provideService(BackgroundGitHubRequest, true),
          Effect.catchCause((cause) => warn("Couldn't check a Thread's branch for its PR", cause)),
          withUnit("ThreadPullRequests.afterTurn"),
        )

      const lookUpEnded = Effect.fnUntraced(function* (lookups: ReadonlyArray<Lookup>) {
        const branches = Arr.dedupeWith(lookups, (a, b) => branchKey(a) === branchKey(b))
        yield* annotateUnit({ ended_lookups: branches.length })
        const answers = yield* github.endedBranchPullRequests(branches)

        return new Map(branches.map((branch, index) => [branchKey(branch), answers[index] ?? []]))
      })

      const save = (toSave: (before: Saved) => ReadonlyArray<SavedPullRequest>) =>
        savedLock.step({
          check: Ref.get(saved).pipe(Effect.map(toSave)),
          save: (found) =>
            Effect.when(
              sql.withTransaction(
                Effect.forEach(
                  found,
                  ({ threadId, ref, branch, url, title, openedAt, ended: end }) => sql`
                    INSERT INTO thread_pull_request
                      (thread_id, owner, repo, number, branch, url, title, opened_at, ended)
                    SELECT id, ${ref.owner}, ${ref.repo}, ${ref.number}, ${branch}, ${url}, ${title},
                      ${DateTime.formatIso(openedAt)}, ${end === null ? null : encodeEnded(end)}
                    FROM thread WHERE id = ${threadId}
                    ON CONFLICT DO UPDATE
                    SET branch = excluded.branch, url = excluded.url, title = excluded.title,
                      ended = excluded.ended
                  `,
                  { concurrency: 1, discard: true },
                ),
              ),
              Effect.succeed(found.length > 0),
            ),
          apply: (found) =>
            savedLock.held.pipe(
              Effect.andThen(
                found.length === 0
                  ? Effect.void
                  : Ref.update(saved, (before): Saved => new Map([...before, ...byKey(found)])),
              ),
              Effect.as(found.length > 0),
            ),
        })

      const list = (...from: Parameters<typeof listOnceIssuesFollow>) =>
        listOnceIssuesFollow(...from).pipe(
          Effect.flatMap((found) => SubscriptionRef.set(listed, found)),
          Effect.catch((error) => warn("Couldn't save the Issues' PRs", error)),
        )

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
            save((before) => pullRequestsToSave(current, visited, mirrored, ended, before))

          if (lookups.length > 0)
            yield* saveWith(new Map()).pipe(
              Effect.andThen(Ref.get(listedFrom)),
              Effect.flatMap((beforeLookUp) => list(current, mirrored, beforeLookUp)),
              Effect.catch((error) => warn("Couldn't save the Threads' PRs", error)),
            )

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

        yield* list(current, mirrored)
        yield* Ref.set(listedFrom, mirrored)
      })

      const endings = yield* SubscriptionRef.make(0)

      const saveEnded = Effect.fnUntraced(function* (toSave: Parameters<typeof save>[0]) {
        if (yield* save(toSave)) yield* SubscriptionRef.update(endings, (count) => count + 1)
      })

      const recordMerged = Effect.fn("ThreadPullRequests.recordMerged")(function* ({
        ref,
        state,
      }: MergedPullRequest) {
        yield* saveEnded((before) =>
          [...before.values()].flatMap((pullRequest) =>
            sameReference(pullRequest.ref, ref) && !isMerged(pullRequest)
              ? [{ ...pullRequest, ended: state }]
              : [],
          ),
        )
      })

      yield* (yield* transcripts.subscribeEnded).pipe(
        Stream.mapEffect(afterTurn, { concurrency: "unbounded" }),
        Stream.runDrain,
        Effect.forkScoped,
      )

      yield* Stream.zipLatestAll(
        threads.watch(),
        threads.visitedBranches(),
        mirror.changes,
        SubscriptionRef.changes(endings),
      ).pipe(
        Stream.switchMap(([current, visited, mirrored]) =>
          Stream.fromEffect(publish(current, visited, mirrored)),
        ),
        Stream.runDrain,
        Effect.catchCause((cause) => warn("Stopped following the Threads' PRs", cause)),
        Effect.forkScoped,
      )

      return ThreadPullRequests.of({
        recordMerged,
        watch: () => SubscriptionRef.changes(listed).pipe(Stream.changesWith(sameList)),
        ofThread: (threadId) =>
          SubscriptionRef.get(listed).pipe(
            Effect.map((all) => all.filter((pr) => pr.threadId === threadId)),
          ),
      })
    }),
  )
}
