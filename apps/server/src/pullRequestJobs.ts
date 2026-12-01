import { type PullRequestRef, referenceKey } from "@glass/contracts"
import {
  Cause,
  Data,
  DateTime,
  Effect,
  Fiber,
  Option,
  Schema,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient } from "effect/sql"

export type Lifecycle<P, F> =
  | { readonly status: "idle" | "waiting" | "finished" | "done" | "cancelled" | "interrupted" }
  | { readonly status: "running"; readonly background: boolean; readonly progress: P }
  | { readonly status: "failed"; readonly failure: F }

type Active = { readonly status: "waiting" | "running" }

export type Stored<F> =
  | Active
  | { readonly status: "finished" | "done" | "cancelled" | "interrupted" }
  | { readonly status: "failed"; readonly failure: F }

export interface JobState<O, P, F> {
  readonly output: O | null
  readonly lifecycle: Lifecycle<P, F>
}

interface Written {
  readonly writtenAt: DateTime.Utc
}

export type JobEvent<O, P, F> = Data.TaggedEnum<{
  Load: { readonly output: O | null; readonly stored: Stored<F> | null }
  Start: { readonly progress: P }
  Queue: {}
  TakeSlot: { readonly progress: P }
  Progress: { readonly change: (progress: P) => P }
  Finish: { readonly output: O }
  Fail: { readonly failure: (progress: P) => F }
  Cancel: { readonly onlyBackground: boolean }
  MarkDone: { readonly writtenAt: DateTime.Utc }
}>

interface JobEventDefinition extends Data.TaggedEnum.WithGenerics<3> {
  readonly taggedEnum: JobEvent<this["A"], this["B"], this["C"]>
}

export const JobEvent = Data.taggedEnum<JobEventDefinition>()

const isActive = (lifecycle: { readonly status: string }): lifecycle is Active =>
  lifecycle.status === "waiting" || lifecycle.status === "running"

export const idle: JobState<never, never, never> = { output: null, lifecycle: { status: "idle" } }

export const transition = <O extends Written, P, F>(
  state: JobState<O, P, F>,
  event: JobEvent<O, P, F>,
): JobState<O, P, F> => {
  const { output, lifecycle } = state

  const to = (next: Lifecycle<P, F>, written: O | null = output): JobState<O, P, F> => ({
    output: written,
    lifecycle: next,
  })

  return JobEvent.$match(event, {
    Load: ({ output: loaded, stored }) =>
      to(
        stored === null
          ? { status: "idle" }
          : isActive(stored)
            ? { status: "interrupted" }
            : stored,
        loaded,
      ),
    Start: ({ progress }) => to({ status: "running", background: false, progress }),
    Queue: () => (output === null && !isActive(lifecycle) ? to({ status: "waiting" }) : state),
    TakeSlot: ({ progress }) =>
      lifecycle.status === "waiting"
        ? to({ status: "running", background: true, progress })
        : state,
    Progress: ({ change }) =>
      lifecycle.status === "running"
        ? to({ ...lifecycle, progress: change(lifecycle.progress) })
        : state,
    Finish: ({ output: written }) =>
      lifecycle.status === "running" ? to({ status: "finished" }, written) : state,
    Fail: ({ failure }) =>
      lifecycle.status === "running"
        ? to({ status: "failed", failure: failure(lifecycle.progress) })
        : state,
    Cancel: ({ onlyBackground }) =>
      lifecycle.status === "waiting" ||
      (lifecycle.status === "running" && (lifecycle.background || !onlyBackground))
        ? to({ status: "cancelled" })
        : state,
    MarkDone: ({ writtenAt }) =>
      lifecycle.status === "finished" &&
      output !== null &&
      DateTime.Equivalence(output.writtenAt, writtenAt)
        ? to({ status: "done" })
        : state,
  })
}

const Row = Schema.Struct({
  status: Schema.Literals([
    "waiting",
    "running",
    "finished",
    "done",
    "failed",
    "cancelled",
    "interrupted",
  ]),
  failure: Schema.NullOr(Schema.String),
})

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))

const kinds = { Tour: "tour", "Agent review": "agent-review" } as const

export interface PullRequestJob<O, P, F> {
  readonly pr: PullRequestRef
  readonly state: SubscriptionRef.SubscriptionRef<JobState<O, P, F>>
  readonly lock: Semaphore.Semaphore
}

export const pullRequestJobs = Effect.fnUntraced(function* <O extends Written, P, F, S>(options: {
  readonly subject: keyof typeof kinds
  readonly load: (pr: PullRequestRef) => Effect.Effect<O | null, F>
  readonly failure: Schema.Codec<F, string>
  readonly storageFailure: () => F
  readonly toState: (state: JobState<O, P, F>) => S
  readonly backgroundSlots: number
}) {
  const sql = yield* SqlClient.SqlClient
  const scope = yield* Scope.Scope
  const jobs = new Map<string, PullRequestJob<O, P, F>>()
  const fibers = new Map<string, Fiber.Fiber<void>>()
  const jobsLock = yield* Semaphore.make(1)
  const backgroundSlots = yield* Semaphore.make(options.backgroundSlots)
  const encodeFailure = Schema.encodeEffect(options.failure)
  const decodeFailure = Schema.decodeEffect(options.failure)
  const kind = kinds[options.subject]

  const where = (pr: PullRequestRef) =>
    sql`kind = ${kind} AND owner = ${pr.owner} AND repo = ${pr.repo} AND number = ${pr.number}`

  const storageFailed = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning(`Couldn't load or save a ${options.subject}`, cause),
      ),
      Effect.mapError(options.storageFailure),
    )

  const bestEffort = <E>(effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.catch((cause) => Effect.logWarning(`Couldn't save a ${options.subject}`, cause)),
    )

  const readStored = (pr: PullRequestRef) =>
    sql`SELECT status, failure FROM pull_request_job WHERE ${where(pr)}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.flatMap(([row]): Effect.Effect<Stored<F> | null, Schema.SchemaError> => {
        if (row === undefined) return Effect.succeed(null)

        if (row.status === "failed")
          return decodeFailure(row.failure ?? "").pipe(
            Effect.map((failure) => ({ status: "failed" as const, failure })),
          )

        return Effect.succeed({ status: row.status })
      }),
    )

  const write = (pr: PullRequestRef, lifecycle: Lifecycle<P, F>) =>
    Effect.gen(function* () {
      const failure = lifecycle.status === "failed" ? yield* encodeFailure(lifecycle.failure) : null

      yield* sql`
        INSERT INTO pull_request_job ${sql.insert({
          kind,
          owner: pr.owner,
          repo: pr.repo,
          number: pr.number,
          status: lifecycle.status,
          failure,
        })}
        ON CONFLICT (kind, owner, repo, number)
        DO UPDATE SET status = excluded.status, failure = excluded.failure
      `
    })

  const jobFor = Effect.fnUntraced(function* (pr: PullRequestRef) {
    const key = referenceKey(pr)
    const existing = jobs.get(key)

    if (existing !== undefined) return existing

    const [output, stored] = yield* Effect.all([options.load(pr), storageFailed(readStored(pr))])
    const loaded = transition<O, P, F>(idle, JobEvent.Load({ output, stored }))

    if (stored !== null && stored.status !== loaded.lifecycle.status)
      yield* bestEffort(write(pr, loaded.lifecycle))

    const job: PullRequestJob<O, P, F> = {
      pr,
      state: yield* SubscriptionRef.make(loaded),
      lock: yield* Semaphore.make(1),
    }

    jobs.set(key, job)

    return job
  }, jobsLock.withPermits(1))

  const locked = <A, E, R>(job: PullRequestJob<O, P, F>, change: Effect.Effect<A, E, R>) =>
    Effect.interruptible(job.lock.take(1)).pipe(
      Effect.andThen(change.pipe(Effect.ensuring(job.lock.release(1)))),
      Effect.uninterruptible,
    )

  const next = (job: PullRequestJob<O, P, F>, event: JobEvent<O, P, F>) =>
    SubscriptionRef.get(job.state).pipe(
      Effect.map((current) => {
        const after = transition(current, event)

        return after === current ? null : after
      }),
    )

  const change = <E>(
    job: PullRequestJob<O, P, F>,
    event: JobEvent<O, P, F>,
    saved: (write: Effect.Effect<void, unknown>) => Effect.Effect<void, E>,
  ) =>
    locked(
      job,
      Effect.gen(function* () {
        const after = yield* next(job, event)

        if (after === null) return false

        yield* saved(write(job.pr, after.lifecycle))
        yield* SubscriptionRef.set(job.state, after)

        return true
      }),
    )

  const stopWork = Effect.fnUntraced(function* (job: PullRequestJob<O, P, F>) {
    const key = referenceKey(job.pr)
    const fiber = fibers.get(key)

    if (fiber === undefined) return

    fibers.delete(key)
    yield* Fiber.interrupt(fiber)
  })

  const fork = Effect.fnUntraced(function* (
    job: PullRequestJob<O, P, F>,
    work: Effect.Effect<void>,
  ) {
    const fiber = yield* work.pipe(Effect.forkIn(scope, { uninterruptible: false }))

    fibers.set(referenceKey(job.pr), fiber)
  })

  const start = Effect.fnUntraced(function* (
    pr: PullRequestRef,
    started: Effect.Effect<P>,
    work: (job: PullRequestJob<O, P, F>) => Effect.Effect<void>,
  ) {
    const job = yield* jobFor(pr)

    yield* locked(
      job,
      Effect.gen(function* () {
        const after = transition(
          yield* SubscriptionRef.get(job.state),
          JobEvent.Start({ progress: yield* started }),
        )

        yield* storageFailed(write(pr, after.lifecycle))
        yield* stopWork(job)
        yield* SubscriptionRef.set(job.state, after)
        yield* fork(job, work(job))
      }),
    )
  })

  const startInBackground = Effect.fnUntraced(function* (
    pr: PullRequestRef,
    started: Effect.Effect<P>,
    work: (job: PullRequestJob<O, P, F>) => Effect.Effect<void>,
  ) {
    const job = yield* jobFor(pr)

    yield* locked(
      job,
      Effect.gen(function* () {
        const after = yield* next(job, JobEvent.Queue())

        if (after === null) return

        yield* storageFailed(write(pr, after.lifecycle))
        yield* SubscriptionRef.set(job.state, after)
        yield* fork(
          job,
          backgroundSlots.withPermits(1)(
            Effect.gen(function* () {
              const initial = yield* started

              if (yield* change(job, JobEvent.TakeSlot({ progress: initial }), bestEffort))
                yield* work(job)
            }),
          ),
        )
      }),
    )
  })

  const stopJob = (job: PullRequestJob<O, P, F>, onlyBackground: boolean) =>
    locked(
      job,
      Effect.gen(function* () {
        const after = yield* next(job, JobEvent.Cancel({ onlyBackground }))

        if (after === null) return

        yield* stopWork(job)
        yield* bestEffort(write(job.pr, after.lifecycle))
        yield* SubscriptionRef.set(job.state, after)
      }),
    )

  const commit = <E>(job: PullRequestJob<O, P, F>, save: Effect.Effect<void, E>, output: O) =>
    locked(
      job,
      Effect.gen(function* () {
        const after = yield* next(job, JobEvent.Finish({ output }))

        if (after === null) return false

        yield* storageFailed(
          save.pipe(Effect.andThen(write(job.pr, after.lifecycle)), sql.withTransaction),
        )
        yield* SubscriptionRef.set(job.state, after)

        return true
      }),
    )

  const progress = (job: PullRequestJob<O, P, F>, update: (current: P) => P) =>
    SubscriptionRef.update(job.state, (current) =>
      transition(current, JobEvent.Progress({ change: update })),
    )

  const settle =
    <E>(
      job: PullRequestJob<O, P, F>,
      event: string,
      failed: (error: Option.Option<E>, progress: P) => F,
    ) =>
    <A>(work: Effect.Effect<A, E>) =>
      work.pipe(
        Effect.withSpan(event, { root: true, attributes: { pr: referenceKey(job.pr) } }),
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : change(
                job,
                JobEvent.Fail({
                  failure: (current) => failed(Cause.findErrorOption(cause), current),
                }),
                bestEffort,
              ),
        ),
        Effect.asVoid,
      )

  const markDone = (pr: PullRequestRef, writtenAt: DateTime.Utc) =>
    jobFor(pr).pipe(
      Effect.flatMap((job) => change(job, JobEvent.MarkDone({ writtenAt }), storageFailed)),
      Effect.asVoid,
    )

  const stop = (pr: PullRequestRef) => {
    const job = jobs.get(referenceKey(pr))

    return job === undefined ? Effect.void : stopJob(job, false)
  }

  const watch = (pr: PullRequestRef) =>
    Stream.unwrap(
      jobFor(pr).pipe(
        Effect.map((job) => SubscriptionRef.changes(job.state).pipe(Stream.map(options.toState))),
      ),
    )

  return {
    jobFor,
    start,
    startInBackground,
    stop,
    stopBackground: () =>
      Effect.forEach([...jobs.values()], (job) => stopJob(job, true), {
        concurrency: "unbounded",
        discard: true,
      }),
    commit,
    progress,
    settle,
    markDone,
    watch,
  }
})
