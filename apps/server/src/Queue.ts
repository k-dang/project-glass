import {
  type ConnectionError,
  EngineFeature,
  GitHubUnavailable,
  type PullRequestRef,
  PullRequestState,
  PullRequestSummary,
  canRunQueueWork,
  QueueAddition,
  QueuedPullRequest,
  QueueError,
  referenceKey,
  Revision,
  type SettingsError,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Schema, Stream, SubscriptionRef } from "effect"
import { SqlClient } from "effect/sql"
import { AgentReviews } from "./AgentReviews"
import { GitHubClient } from "./github/GitHubClient"
import type { LookedUpPullRequest } from "./github/queuedPullRequests"
import { queueWorkOf, SettingsStore, withQueueWork } from "./SettingsStore"
import { Tours } from "./Tours"
import { WriteLock } from "./writeLock"

const queueLock = WriteLock.keyed("Queue.write")

const queueKey = "queue"

const holdingQueue = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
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

const loadFailed = () => new QueueError({ message: "Couldn't load your Queue. Try again." })

const saveFailed = () => new QueueError({ message: "Couldn't save your Queue. Try again." })

const missingProblem = new GitHubUnavailable({
  message: "GitHub no longer gives Glass this PR. It may be gone, or this Connection can't see it.",
})

const keyOf = (queued: QueuedPullRequest) => referenceKey(queued.pullRequest.ref)

type Saved = Pick<LookedUpPullRequest, "id" | "summary" | "state"> & {
  readonly revision: Revision | null
}

type Candidate = Pick<QueuedPullRequest, "pullRequest" | "state" | "revision" | "problem">

interface QueueWork {
  readonly subject: string
  readonly start: (pr: PullRequestRef, revision: Revision) => Effect.Effect<void, unknown>
  readonly cancel: (pr: PullRequestRef) => Effect.Effect<void>
  readonly cancelBackground: () => Effect.Effect<void>
}

export class Queue extends Context.Service<
  Queue,
  {
    readonly saved: () => Effect.Effect<ReadonlyArray<QueuedPullRequest>, QueueError>
    readonly watch: () => Stream.Stream<ReadonlyArray<QueuedPullRequest>, QueueError>
    readonly refresh: () => Effect.Effect<void, QueueError | ConnectionError>
    readonly add: (
      references: ReadonlyArray<PullRequestRef>,
    ) => Effect.Effect<QueueAddition, QueueError | ConnectionError>
    readonly remove: (
      reference: PullRequestRef,
    ) => Effect.Effect<QueuedPullRequest | null, QueueError>
    readonly restore: (queued: QueuedPullRequest) => Effect.Effect<void, QueueError>
    readonly opened: (reference: PullRequestRef) => Effect.Effect<void>
    readonly reviewed: (pullRequestId: string) => Effect.Effect<void>
    readonly enabled: (feature: EngineFeature) => Effect.Effect<boolean, SettingsError>
    readonly setEnabled: (
      feature: EngineFeature,
      enabled: boolean,
    ) => Effect.Effect<void, SettingsError>
  }
>()("@glass/server/Queue") {
  static readonly layer = Layer.effect(
    Queue,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const github = yield* GitHubClient
      const tours = yield* Tours
      const agentReviews = yield* AgentReviews
      const settings = yield* SettingsStore
      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso))
      const writes = yield* SubscriptionRef.make(0)

      const announce = Effect.ensuring(SubscriptionRef.update(writes, (count) => count + 1))

      const read = Effect.gen(function* () {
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
          ORDER BY queued_at, reference_key
        `

        return (yield* decodeRows(rows)).map(
          ({ missing, base, head, ...row }) =>
            new QueuedPullRequest({
              ...row,
              revision: base === null || head === null ? null : new Revision({ base, head }),
              problem: missing ? missingProblem : null,
            }),
        )
      }).pipe(
        Effect.tapError((cause) => Effect.logWarning("Couldn't load the Queue", cause)),
        Effect.mapError(loadFailed),
      )

      const logSaveFailure = Effect.tapError((cause: unknown) =>
        Effect.logWarning("Couldn't save the Queue", cause),
      )

      const work: Record<EngineFeature, QueueWork> = {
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
        settings.read().pipe(Effect.map((saved) => queueWorkOf(saved, feature)))

      const startWork = (candidates: ReadonlyArray<Candidate>) =>
        Effect.gen(function* () {
          const saved = yield* settings.read()
          const turnedOn = EngineFeature.literals.filter((feature) => queueWorkOf(saved, feature))

          for (const candidate of candidates) {
            if (!canRunQueueWork(candidate)) continue
            const { pullRequest, revision } = candidate

            yield* Effect.forEach(
              turnedOn,
              (feature) =>
                work[feature]
                  .start(pullRequest.ref, revision)
                  .pipe(
                    Effect.catch((cause) =>
                      Effect.logWarning(
                        `Couldn't start a ${work[feature].subject} for a queued PR`,
                        cause,
                      ),
                    ),
                  ),
              { concurrency: 1, discard: true },
            )
          }
        }).pipe(
          Effect.catch((cause) => Effect.logWarning("Couldn't start work for the Queue", cause)),
        )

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
        yield* sql`
          INSERT INTO queued_pull_request ${sql.insert({
            reference_key: referenceKey(summary.ref),
            node_id: id,
            queued_at: DateTime.formatIso(queuedAt),
            summary: yield* encodeSummary(summary),
            state,
            opened_at: marks.openedAt,
            missing: marks.missing ? 1 : 0,
            base: revision?.base ?? null,
            head: revision?.head ?? null,
          })}
          ON CONFLICT DO NOTHING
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

      const update = Effect.fnUntraced(function* (
        queued: QueuedPullRequest,
        pullRequest: LookedUpPullRequest | null,
      ) {
        if (pullRequest === null) {
          return yield* sql`
            UPDATE queued_pull_request SET missing = 1 WHERE reference_key = ${keyOf(queued)}
          `
        }

        const { id, summary, state, revision } = pullRequest

        return yield* sql`
          UPDATE queued_pull_request
          SET ${sql.update({
            node_id: id,
            summary: yield* encodeSummary(summary),
            state,
            missing: 0,
            base: revision.base,
            head: revision.head,
          })}
          WHERE reference_key = ${keyOf(queued)}
        `
      })

      const told = <A>(value: A) =>
        SubscriptionRef.update(writes, (count) => count + 1).pipe(Effect.as(value))

      const add = Effect.fn("Queue.add")((references: ReadonlyArray<PullRequestRef>) =>
        queueLock.step(queueKey, {
          check: Effect.gen(function* () {
            const requested = [
              ...new Map(references.map((ref) => [referenceKey(ref), ref])).values(),
            ]

            const queued = new Set((yield* read).map(keyOf))
            const alreadyQueued = requested.filter((ref) => queued.has(referenceKey(ref)))
            const unqueued = requested.filter((ref) => !queued.has(referenceKey(ref)))
            const found = unqueued.length === 0 ? [] : yield* github.queuedPullRequests(unqueued)
            const added: Array<LookedUpPullRequest> = []
            const notFound: Array<PullRequestRef> = []

            for (const [index, ref] of unqueued.entries()) {
              const pullRequest = found[index] ?? null

              if (pullRequest === null) notFound.push(ref)
              else if (queued.has(referenceKey(pullRequest.summary.ref))) alreadyQueued.push(ref)
              else {
                queued.add(referenceKey(pullRequest.summary.ref))
                added.push(pullRequest)
              }
            }

            return { added, alreadyQueued, notFound }
          }),
          save: (planned) =>
            holdingQueue(
              sql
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
                .pipe(logSaveFailure, Effect.mapError(saveFailed), Effect.as(planned)),
            ),
          apply: (planned) =>
            holdingQueue(
              startWork(
                planned.added.map(({ summary, state, revision }) => ({
                  pullRequest: summary,
                  state,
                  revision,
                  problem: null,
                })),
              ).pipe(
                Effect.andThen(
                  told(
                    new QueueAddition({
                      added: planned.added.map(({ summary }) => summary.ref),
                      alreadyQueued: planned.alreadyQueued,
                      notFound: planned.notFound,
                    }),
                  ),
                ),
              ),
            ),
        }),
      )

      const refresh = Effect.fn("Queue.refresh")(() =>
        queueLock.step(queueKey, {
          check: Effect.gen(function* () {
            const before = yield* read

            if (before.length === 0) return { before, found: [] }

            return {
              before,
              found: yield* github.queuedPullRequests(
                before.map((queued) => queued.pullRequest.ref),
              ),
            }
          }),
          save: ({ before, found }) =>
            holdingQueue(
              before.length === 0
                ? Effect.succeed({ before, found })
                : sql
                    .withTransaction(
                      Effect.forEach(
                        before,
                        (queued, index) => update(queued, found[index] ?? null),
                        { concurrency: 1, discard: true },
                      ),
                    )
                    .pipe(
                      logSaveFailure,
                      Effect.mapError(saveFailed),
                      Effect.as({ before, found }),
                    ),
            ),
          apply: () => holdingQueue(told(undefined).pipe(Effect.asVoid)),
        }),
      )

      const remove = Effect.fn("Queue.remove")((reference: PullRequestRef) =>
        queueLock.step<
          QueuedPullRequest | null,
          QueuedPullRequest | null,
          QueuedPullRequest | null,
          QueueError,
          never,
          QueueError
        >(queueKey, {
          check: Effect.map(
            read,
            (rows): QueuedPullRequest | null =>
              rows.find((queued) => keyOf(queued) === referenceKey(reference)) ?? null,
          ),
          save: (removed) =>
            holdingQueue(
              sql`DELETE FROM queued_pull_request WHERE reference_key = ${referenceKey(reference)}`.pipe(
                logSaveFailure,
                Effect.mapError(saveFailed),
                Effect.as(removed),
              ),
            ),
          apply: (removed) =>
            holdingQueue(
              Effect.gen(function* () {
                if (removed !== null) yield* cancelWork(removed.pullRequest.ref)

                return yield* told(removed)
              }),
            ),
        }),
      )

      const restore = Effect.fn("Queue.restore")((queued: QueuedPullRequest) =>
        queueLock.step(queueKey, {
          check: Effect.gen(function* () {
            return queued.openedSinceQueued ? yield* now : null
          }),
          save: (openedAt) =>
            holdingQueue(
              insert(
                queued.queuedAt,
                {
                  id: queued.id,
                  summary: queued.pullRequest,
                  state: queued.state,
                  revision: queued.revision,
                },
                { openedAt, missing: queued.problem !== null },
              ).pipe(logSaveFailure, Effect.mapError(saveFailed)),
            ),
          apply: () => holdingQueue(startWork([queued]).pipe(Effect.andThen(told(undefined)))),
        }),
      )

      const opened = Effect.fn("Queue.opened")(
        function* (reference: PullRequestRef) {
          const openedAt = yield* now

          yield* sql`
            UPDATE queued_pull_request SET opened_at = ${openedAt}
            WHERE reference_key = ${referenceKey(reference)} AND opened_at IS NULL
          `
        },
        Effect.catch((cause) => Effect.logWarning("Couldn't mark a queued PR opened", cause)),
        announce,
      )

      const reviewed = Effect.fn("Queue.reviewed")((pullRequestId: string) =>
        queueLock.step(queueKey, {
          check: Effect.void,
          save: () =>
            holdingQueue(
              sql<{ readonly summary: string }>`
                DELETE FROM queued_pull_request WHERE node_id = ${pullRequestId} RETURNING summary
              `.pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Couldn't take a reviewed PR out of the Queue", cause).pipe(
                    Effect.as([]),
                  ),
                ),
              ),
            ),
          apply: (_checked, rows) =>
            holdingQueue(
              Effect.forEach(
                rows,
                ({ summary }) =>
                  decodeSummary(summary).pipe(Effect.flatMap(({ ref }) => cancelWork(ref))),
                { concurrency: 1, discard: true },
              ).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Couldn't take a reviewed PR out of the Queue", cause),
                ),
                Effect.andThen(told(undefined)),
                Effect.asVoid,
              ),
            ),
        }),
      )

      const setEnabled = Effect.fn("Queue.setEnabled")((feature: EngineFeature, on: boolean) =>
        queueLock.step(queueKey, {
          check: Effect.void,
          save: () =>
            holdingQueue(settings.update((current) => withQueueWork(current, feature, on))),
          apply: () => holdingQueue(on ? Effect.void : work[feature].cancelBackground()),
        }),
      )

      return Queue.of({
        saved: () => read,
        watch: () => SubscriptionRef.changes(writes).pipe(Stream.mapEffect(() => read)),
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
