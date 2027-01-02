import {
  PullRequestStatus,
  type PullRequestRef,
  type Revision,
  requestedReviewerNames,
} from "@glass/contracts"
import {
  Clock,
  Context,
  Layer,
  DateTime,
  Effect,
  Equal,
  Latch,
  Option,
  PubSub,
  RcMap,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import type { MergedPullRequest } from "./github/merging"
import { WriteLock } from "./writeLock"

type Read = GitHubClient["Service"]["pullRequestStatus"]

type Snapshot = Effect.Success<ReturnType<Read>>

type Baseline = {
  readonly revision: Revision
  readonly updatedAt: DateTime.Utc
  readonly requestedReviewers: ReadonlyArray<string>
}

const POLL_INTERVAL = 30_000

type Observation = {
  readonly snapshot: Snapshot | null
  readonly observedAt: bigint
  readonly failed: boolean
  readonly due: number
}

const statusLock = WriteLock.keyed("PullRequestStatus.publish")

const sameStatus = Schema.toEquivalence(Schema.NullOr(PullRequestStatus))

const sameRequests = Schema.toEquivalence(Schema.Array(Schema.String))

const differs = (current: Snapshot, workspace: Baseline) =>
  !Equal.equals(current.revision, workspace.revision) ||
  !DateTime.Equivalence(current.updatedAt, workspace.updatedAt) ||
  !sameRequests(requestedReviewerNames(current.status.reviewers), workspace.requestedReviewers)

const make = Effect.gen(function* () {
  const github = yield* GitHubClient

  const merges = yield* PubSub.unbounded<MergedPullRequest>()

  const observations = yield* RcMap.make({
    idleTimeToLive: POLL_INTERVAL,
    lookup: (_id: string) => SubscriptionRef.make<Observation | undefined>(undefined),
  })

  const publish = (
    id: string,
    latest: SubscriptionRef.SubscriptionRef<Observation | undefined>,
    started: bigint,
    snapshot: Snapshot | null,
    nextPollIn = POLL_INTERVAL,
  ) =>
    statusLock.step(id, {
      check: Effect.all([SubscriptionRef.get(latest), Clock.currentTimeMillis], { concurrency: 1 }),
      save: () => Effect.void,
      apply: ([previous, now]) => {
        const due = now + nextPollIn

        if (previous !== undefined && previous.observedAt > started) return Effect.void

        const merged = snapshot?.merged ?? null
        const isNews = merged !== null && (previous?.snapshot?.merged ?? null) === null

        return SubscriptionRef.set(latest, {
          snapshot: snapshot ?? previous?.snapshot ?? null,
          observedAt: snapshot === null ? (previous?.observedAt ?? 0n) : started,
          failed: snapshot === null,
          due,
        }).pipe(Effect.andThen(isNews ? PubSub.publish(merges, merged) : Effect.void))
      },
    })

  const load = Effect.fnUntraced(function* (ref: PullRequestRef) {
    const started = yield* Clock.monotonicTimeNanos
    const workspace = yield* github.pullRequest(ref)
    const { pullRequest, revision, updatedAt } = workspace
    yield* Effect.scoped(
      RcMap.get(observations, pullRequest.id).pipe(
        Effect.flatMap((latest) =>
          publish(
            pullRequest.id,
            latest,
            started,
            { status: new PullRequestStatus(pullRequest), revision, updatedAt, merged: null },
            pullRequest.state === "merged" ? 0 : POLL_INTERVAL,
          ),
        ),
      ),
    )

    return workspace
  })

  const active = yield* RcMap.make({
    lookup: Effect.fnUntraced(function* (id: string) {
      const latest = yield* RcMap.get(observations, id)
      const refresh = yield* Latch.make()

      const poll = Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(latest)
        const remaining = (current?.due ?? 0) - (yield* Clock.currentTimeMillis)

        if (remaining > 0) {
          yield* Effect.raceFirst(refresh.await, Effect.sleep(remaining))

          if (!refresh.isOpen() && current !== (yield* SubscriptionRef.get(latest))) return
        }

        const started = yield* Clock.monotonicTimeNanos

        const result = yield* github.pullRequestStatus(id).pipe(
          Effect.provideService(BackgroundGitHubRequest, true),
          Effect.catch(() => Effect.succeed(null)),
        )

        yield* refresh.close
        yield* publish(id, latest, started, result)
      })

      yield* Effect.forkScoped(Effect.forever(poll))

      return { latest, refresh }
    }),
  })

  const watch = ({
    pullRequestId,
    workspace,
  }: {
    readonly pullRequestId: string
    readonly workspace: Baseline
  }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { latest, refresh } = yield* RcMap.get(active, pullRequestId)
        const cached = yield* SubscriptionRef.get(latest)

        const recheck =
          cached !== undefined && (cached.failed || cached.due <= (yield* Clock.currentTimeMillis))

        if (recheck) yield* refresh.open
        let changed = false

        return SubscriptionRef.changes(latest).pipe(
          Stream.filter(
            (value): value is Observation => value !== undefined && (!recheck || value !== cached),
          ),
          Stream.map(({ snapshot: value }) => {
            if (value !== null && differs(value, workspace)) changed = true

            return { status: value?.status ?? null, changed }
          }),
          Stream.changesWith((a, b) => a.changed === b.changed && sameStatus(a.status, b.status)),
        )
      }),
    )

  const refresh = (id: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const entry = yield* RcMap.getOption(active, id)

        if (Option.isSome(entry)) yield* entry.value.refresh.open
      }),
    )

  const merged = (id: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cached = yield* RcMap.getOption(observations, id)

        if (Option.isNone(cached)) return
        const latest = cached.value
        yield* statusLock.step(id, {
          check: Clock.monotonicTimeNanos,
          save: () => Effect.void,
          apply: (now) =>
            SubscriptionRef.set(latest, { snapshot: null, observedAt: now, failed: false, due: 0 }),
        })
        yield* refresh(id)
      }),
    )

  const subscribeMerges = PubSub.subscribe(merges).pipe(Effect.map(Stream.fromSubscription))

  return { load, watch, refresh, merged, subscribeMerges }
})

export class PullRequestStatuses extends Context.Service<
  PullRequestStatuses,
  Effect.Success<typeof make>
>()("@glass/server/PullRequestStatuses") {
  static readonly layer = Layer.effect(PullRequestStatuses, make)
}
