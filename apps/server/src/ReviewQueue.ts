import {
  type ConnectionError,
  EngineFeature,
  GitHubUnavailable,
  type PullRequestRef,
  PullRequestState,
  PullRequestSummary,
  canRunReviewQueueWork,
  ReviewQueueAddition,
  QueuedPullRequest,
  ReviewQueueError,
  referenceKey,
  Revision,
  sameReference,
  type SettingsError,
} from "@glass/contracts"
import {
  Cache,
  Clock,
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  RcMap,
  Result,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient } from "effect/sql"
import { AgentReviews } from "./AgentReviews"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { GitHubClient } from "./github/GitHubClient"
import type { LookedUpPullRequest } from "./github/queuedPullRequests"
import { reviewQueueWorkOf, SettingsStore, withReviewQueueWork } from "./SettingsStore"
import { storedOr } from "./storedOr"
import { Tours } from "./Tours"
import { WriteLock } from "./writeLock"
import { warn } from "./diagnosticLog"

const queueLock = WriteLock.keyed("ReviewQueue.write")

const refreshLock = WriteLock.keyed("ReviewQueue.refresh")

const sameRow = Schema.toEquivalence(QueuedPullRequest)

const pollInterval = 30_000

type RefreshProblem = ReviewQueueError | ConnectionError | null

const queueKey = "queue"

const holdingReviewQueue = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(queueLock.held, effect)

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      queuedAt: Schema.DateTimeUtcFromString,
      pullRequest: Schema.fromJsonString(PullRequestSummary),
      state: PullRequestState,
      openedSinceQueued: Schema.BooleanFromBit,
      missing: Schema.BooleanFromBit,
      base: Schema.NullOr(Schema.String),
      head: Schema.NullOr(Schema.String),
    }),
  ),
)

const decodeSummary = Schema.decodeUnknownEffect(Schema.fromJsonString(PullRequestSummary))

const encodeSummary = Schema.encodeEffect(Schema.fromJsonString(PullRequestSummary))

const loaded = storedOr(
  () => new ReviewQueueError({ message: "Couldn't load your Review queue. Try again." }),
)

const saved = storedOr(
  () => new ReviewQueueError({ message: "Couldn't save your Review queue. Try again." }),
)

const missingProblem = new GitHubUnavailable({
  message: "GitHub no longer gives Glass this PR. It may be gone, or this Connection can't see it.",
})

type Saved = Pick<LookedUpPullRequest, "id" | "summary" | "state"> & {
  readonly revision: Revision | null
}

type Candidate = Pick<QueuedPullRequest, "pullRequest" | "state" | "revision" | "problem">

interface ReviewQueueWork {
  readonly subject: string
  readonly start: (pr: PullRequestRef, revision: Revision) => Effect.Effect<void, unknown>
  readonly cancel: (pr: PullRequestRef) => Effect.Effect<void>
  readonly cancelBackground: () => Effect.Effect<void>
}

export class ReviewQueue extends Context.Service<
  ReviewQueue,
  {
    readonly saved: () => Effect.Effect<ReadonlyArray<QueuedPullRequest>, ReviewQueueError>
    readonly watch: () => Stream.Stream<ReadonlyArray<QueuedPullRequest>, ReviewQueueError>
    readonly watchRefresh: () => Stream.Stream<RefreshProblem>
    readonly refresh: () => Effect.Effect<void, ReviewQueueError | ConnectionError>
    readonly add: (
      references: ReadonlyArray<PullRequestRef>,
    ) => Effect.Effect<ReviewQueueAddition, ReviewQueueError | ConnectionError>
    readonly remove: (
      reference: PullRequestRef,
    ) => Effect.Effect<QueuedPullRequest | null, ReviewQueueError>
    readonly restore: (queued: QueuedPullRequest) => Effect.Effect<void, ReviewQueueError>
    readonly opened: (reference: PullRequestRef) => Effect.Effect<void>
    readonly reviewed: (pullRequestId: string) => Effect.Effect<void>
    readonly enabled: (feature: EngineFeature) => Effect.Effect<boolean, SettingsError>
    readonly setEnabled: (
      feature: EngineFeature,
      enabled: boolean,
    ) => Effect.Effect<void, SettingsError>
  }
>()("@glass/server/ReviewQueue") {
  static readonly layer = Layer.effect(
    ReviewQueue,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const github = yield* GitHubClient
      const tours = yield* Tours
      const agentReviews = yield* AgentReviews
      const settings = yield* SettingsStore
      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso))
      const writes = yield* SubscriptionRef.make(0)

      const load = Effect.gen(function* () {
        const rows = yield* sql`
          SELECT
            node_id AS id,
            queued_at AS queuedAt,
            summary AS pullRequest,
            state,
            opened_at IS NOT NULL AS openedSinceQueued,
            missing,
            base,
            head
          FROM queued_pull_request
          ORDER BY queued_at, node_id
        `

        return (yield* decodeRows(rows)).map(
          ({ missing, base, head, ...row }) =>
            new QueuedPullRequest({
              ...row,
              revision: base === null || head === null ? null : new Revision({ base, head }),
              problem: missing ? missingProblem : null,
            }),
        )
      }).pipe(loaded("load the Review queue"))

      const snapshots = yield* Cache.makeWith(() => load, {
        capacity: 1,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Infinity : 0),
      })

      const read = Cache.get(snapshots, queueKey)
      const announce = SubscriptionRef.update(writes, (count) => count + 1)
      const changed = Cache.invalidate(snapshots, queueKey).pipe(Effect.andThen(announce))

      const work: Record<EngineFeature, ReviewQueueWork> = {
        tours: {
          subject: "Tour",
          start: tours.writeInBackground,
          cancel: tours.cancel,
          cancelBackground: tours.cancelBackground,
        },
        agentReviews: {
          subject: "Agent review",
          start: agentReviews.startInBackground,
          cancel: agentReviews.cancel,
          cancelBackground: agentReviews.cancelBackground,
        },
      }

      const enabled = (feature: EngineFeature) =>
        settings.read().pipe(Effect.map((current) => reviewQueueWorkOf(current, feature)))

      const startWork = (candidates: ReadonlyArray<Candidate>) =>
        Effect.gen(function* () {
          const current = yield* settings.read()

          const turnedOn = EngineFeature.literals.filter((feature) =>
            reviewQueueWorkOf(current, feature),
          )

          for (const candidate of candidates) {
            if (!canRunReviewQueueWork(candidate)) continue
            const { pullRequest, revision } = candidate

            yield* Effect.forEach(
              turnedOn,
              (feature) =>
                work[feature]
                  .start(pullRequest.ref, revision)
                  .pipe(
                    Effect.catch((cause) =>
                      warn(`Couldn't start a ${work[feature].subject} for a queued PR`, cause),
                    ),
                  ),
              { concurrency: 1, discard: true },
            )
          }
        }).pipe(Effect.catch((cause) => warn("Couldn't start work for the Review queue", cause)))

      const cancelWork = (ref: PullRequestRef) =>
        Effect.forEach(EngineFeature.literals, (feature) => work[feature].cancel(ref), {
          concurrency: 1,
          discard: true,
        })

      const insert = Effect.fnUntraced(function* (
        queuedAt: DateTime.Utc,
        { id, summary, state, revision }: Saved,
        marks: { readonly openedAt: string | null; readonly missing: boolean },
      ) {
        return yield* sql`
          INSERT INTO queued_pull_request ${sql.insert({
            node_id: id,
            queued_at: DateTime.formatIso(queuedAt),
            summary: yield* encodeSummary(summary),
            state,
            opened_at: marks.openedAt,
            missing: marks.missing ? 1 : 0,
            base: revision?.base ?? null,
            head: revision?.head ?? null,
          })}
          ON CONFLICT DO NOTHING RETURNING node_id
        `
      })

      const nextQueuedAt = Effect.gen(function* () {
        const [row] = yield* sql<{ readonly last: string | null }>`
          SELECT MAX(queued_at) AS last FROM queued_pull_request
        `

        const current = yield* DateTime.now

        return row?.last == null
          ? current
          : DateTime.max(current, DateTime.add(DateTime.makeUnsafe(row.last), { milliseconds: 1 }))
      })

      const update = Effect.fnUntraced(function* (next: QueuedPullRequest) {
        yield* sql`
          UPDATE queued_pull_request
          SET ${sql.update({
            summary: yield* encodeSummary(next.pullRequest),
            state: next.state,
            missing: next.problem === null ? 0 : 1,
            base: next.revision?.base ?? null,
            head: next.revision?.head ?? null,
          })}
          WHERE node_id = ${next.id}
        `
      })

      const add = Effect.fn("ReviewQueue.add")((references: ReadonlyArray<PullRequestRef>) =>
        queueLock.step(queueKey, {
          check: Effect.gen(function* () {
            const requested = [
              ...new Map(references.map((ref) => [referenceKey(ref), ref])).values(),
            ]

            const rows = yield* read
            const queued = new Set(rows.map(({ pullRequest }) => referenceKey(pullRequest.ref)))
            const queuedIds = new Set(rows.map(({ id }) => id))
            const alreadyQueued = requested.filter((ref) => queued.has(referenceKey(ref)))
            const unqueued = requested.filter((ref) => !queued.has(referenceKey(ref)))
            const found = unqueued.length === 0 ? [] : yield* github.queuedPullRequests(unqueued)
            const added: Array<LookedUpPullRequest> = []
            const notFound: Array<PullRequestRef> = []

            for (const [index, ref] of unqueued.entries()) {
              const pullRequest = found[index] ?? null

              if (pullRequest === null) notFound.push(ref)
              else if (queuedIds.has(pullRequest.id)) alreadyQueued.push(ref)
              else {
                queuedIds.add(pullRequest.id)
                added.push(pullRequest)
              }
            }

            return { added, alreadyQueued, notFound }
          }),
          save: (planned) =>
            holdingReviewQueue(
              planned.added.length === 0
                ? Effect.void
                : sql
                    .withTransaction(
                      Effect.gen(function* () {
                        const queuedAt = yield* nextQueuedAt

                        yield* Effect.forEach(
                          planned.added,
                          (pullRequest, index) =>
                            insert(DateTime.add(queuedAt, { milliseconds: index }), pullRequest, {
                              openedAt: null,
                              missing: false,
                            }),
                          { concurrency: 1, discard: true },
                        )
                      }),
                    )
                    .pipe(saved("save the Review queue")),
            ),
          apply: ({ added, alreadyQueued, notFound }) =>
            holdingReviewQueue(
              Effect.gen(function* () {
                if (added.length > 0) {
                  yield* startWork(
                    added.map(({ summary, state, revision }) => ({
                      pullRequest: summary,
                      state,
                      revision,
                      problem: null,
                    })),
                  )
                  yield* changed
                }

                return new ReviewQueueAddition({
                  added: added.map(({ summary }) => summary.ref),
                  alreadyQueued,
                  notFound,
                })
              }),
            ),
        }),
      )

      const sync = queueLock.step(queueKey, {
        check: Effect.gen(function* () {
          const before = yield* read

          const found =
            before.length === 0
              ? []
              : yield* github.queuedPullRequests(before.map((queued) => queued.pullRequest.ref))

          const updates: Array<ReturnType<typeof update>> = []

          const rows = before.map((queued, index) => {
            const underThisName = found[index] ?? null
            const pr = underThisName?.id === queued.id ? underThisName : null

            const next = new QueuedPullRequest({
              queuedAt: queued.queuedAt,
              openedSinceQueued: queued.openedSinceQueued,
              id: queued.id,
              pullRequest: pr?.summary ?? queued.pullRequest,
              state: pr?.state ?? queued.state,
              revision: pr?.revision ?? queued.revision,
              problem: pr === null ? missingProblem : null,
            })

            if (sameRow(queued, next)) return queued
            updates.push(update(next))

            return next
          })

          return { rows, updates }
        }),
        save: ({ updates }) =>
          holdingReviewQueue(
            updates.length === 0
              ? Effect.void
              : sql
                  .withTransaction(Effect.all(updates, { concurrency: 1, discard: true }))
                  .pipe(saved("save the Review queue")),
          ),
        apply: ({ rows, updates }) =>
          holdingReviewQueue(
            updates.length === 0
              ? Effect.void
              : Cache.set(snapshots, queueKey, rows).pipe(Effect.andThen(announce)),
          ),
      })

      const latest = yield* SubscriptionRef.make<{ due: number; problem: RefreshProblem }>({
        due: 0,
        problem: null,
      })

      const flight = yield* RcMap.make({
        lookup: () =>
          refreshLock
            .step(queueKey, {
              check: Effect.gen(function* () {
                const result = yield* sync.pipe(
                  Effect.provideService(BackgroundGitHubRequest, true),
                  Effect.result,
                )

                return { result, due: (yield* Clock.currentTimeMillis) + pollInterval }
              }),
              save: () => Effect.void,
              apply: ({ result, due }) =>
                SubscriptionRef.set(latest, {
                  due,
                  problem: Result.isFailure(result) ? result.failure : null,
                }).pipe(Effect.as(result)),
            })
            .pipe(Effect.flatMap(Effect.fromResult)),
      })

      const refresh = Effect.fn("ReviewQueue.refresh")(() =>
        Effect.scoped(RcMap.get(flight, queueKey)),
      )

      const poll = Effect.gen(function* () {
        if ((yield* SubscriptionRef.get(latest)).problem !== null) yield* Effect.ignore(refresh())

        return yield* Effect.forever(
          Effect.gen(function* () {
            const { due } = yield* SubscriptionRef.get(latest)
            const remaining = due - (yield* Clock.currentTimeMillis)

            if (remaining > 0) yield* Effect.sleep(remaining)
            else yield* Effect.ignore(refresh())
          }),
        )
      })

      const active = yield* RcMap.make({ lookup: () => Effect.forkScoped(poll) })

      const watchRefresh = () =>
        Stream.unwrap(
          RcMap.get(active, queueKey).pipe(
            Effect.as(
              SubscriptionRef.changes(latest).pipe(
                Stream.map(({ problem }) => problem),
                Stream.changes,
              ),
            ),
          ),
        )

      const queuedAs = (reference: PullRequestRef) =>
        Effect.map(
          read,
          (rows): QueuedPullRequest | null =>
            rows.find(({ pullRequest }) => sameReference(pullRequest.ref, reference)) ?? null,
        )

      const remove = Effect.fn("ReviewQueue.remove")((reference: PullRequestRef) =>
        queueLock.step<
          QueuedPullRequest | null,
          QueuedPullRequest | null,
          QueuedPullRequest | null,
          ReviewQueueError,
          never,
          ReviewQueueError
        >(queueKey, {
          check: queuedAs(reference),
          save: (removed) =>
            holdingReviewQueue(
              removed === null
                ? Effect.succeed(null)
                : sql`DELETE FROM queued_pull_request WHERE node_id = ${removed.id}`.pipe(
                    saved("save the Review queue"),
                    Effect.as(removed),
                  ),
            ),
          apply: (removed) =>
            holdingReviewQueue(
              Effect.gen(function* () {
                if (removed !== null) {
                  yield* cancelWork(removed.pullRequest.ref)
                  yield* changed
                }

                return removed
              }),
            ),
        }),
      )

      const restore = Effect.fn("ReviewQueue.restore")((queued: QueuedPullRequest) =>
        queueLock.step(queueKey, {
          check: Effect.gen(function* () {
            return queued.openedSinceQueued ? yield* now : null
          }),
          save: (openedAt) =>
            holdingReviewQueue(
              insert(
                queued.queuedAt,
                {
                  id: queued.id,
                  summary: queued.pullRequest,
                  state: queued.state,
                  revision: queued.revision,
                },
                { openedAt, missing: queued.problem !== null },
              ).pipe(saved("save the Review queue")),
            ),
          apply: (_, rows) =>
            holdingReviewQueue(
              rows.length === 0 ? Effect.void : startWork([queued]).pipe(Effect.andThen(changed)),
            ),
        }),
      )

      const opened = Effect.fn("ReviewQueue.opened")((reference: PullRequestRef) =>
        queueLock
          .step(queueKey, {
            check: Effect.all({ queued: queuedAs(reference), openedAt: now }, { concurrency: 1 }),
            save: ({ queued, openedAt }) =>
              holdingReviewQueue(
                queued === null
                  ? Effect.succeed([])
                  : sql`
                      UPDATE queued_pull_request SET opened_at = ${openedAt}
                      WHERE node_id = ${queued.id} AND opened_at IS NULL
                      RETURNING node_id
                    `,
              ),
            apply: (_, rows) => holdingReviewQueue(rows.length === 0 ? Effect.void : changed),
          })
          .pipe(Effect.catch((cause) => warn("Couldn't mark a queued PR opened", cause))),
      )

      const reviewed = Effect.fn("ReviewQueue.reviewed")((pullRequestId: string) =>
        queueLock.step(queueKey, {
          check: Effect.void,
          save: () =>
            holdingReviewQueue(
              sql<{ readonly summary: string }>`
                DELETE FROM queued_pull_request WHERE node_id = ${pullRequestId} RETURNING summary
              `.pipe(
                Effect.catch((cause) =>
                  warn("Couldn't take a reviewed PR out of the Review queue", cause).pipe(
                    Effect.as([]),
                  ),
                ),
              ),
            ),
          apply: (_checked, rows) =>
            holdingReviewQueue(
              Effect.forEach(
                rows,
                ({ summary }) =>
                  decodeSummary(summary).pipe(Effect.flatMap(({ ref }) => cancelWork(ref))),
                { concurrency: 1, discard: true },
              ).pipe(
                Effect.catch((cause) =>
                  warn("Couldn't take a reviewed PR out of the Review queue", cause),
                ),
                Effect.andThen(rows.length === 0 ? Effect.void : changed),
                Effect.asVoid,
              ),
            ),
        }),
      )

      const setEnabled = Effect.fn("ReviewQueue.setEnabled")(
        (feature: EngineFeature, on: boolean) =>
          queueLock.step(queueKey, {
            check: Effect.void,
            save: () =>
              holdingReviewQueue(
                settings.update((current) => withReviewQueueWork(current, feature, on)),
              ),
            apply: () => holdingReviewQueue(on ? Effect.void : work[feature].cancelBackground()),
          }),
      )

      return ReviewQueue.of({
        saved: () => read,
        watch: () =>
          SubscriptionRef.changes(writes).pipe(
            Stream.mapEffect(() => read),
            Stream.changes,
          ),
        watchRefresh,
        refresh,
        add,
        remove,
        restore,
        opened,
        reviewed,
        enabled,
        setEnabled,
      })
    }),
  )
}
