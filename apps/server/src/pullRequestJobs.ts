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
import { WriteLock } from "./writeLock"

const jobsLock = WriteLock.keyed("PullRequestJobs.jobs")

const jobLock = WriteLock.keyed("PullRequestJobs.job")

const holdingJobs = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(jobsLock.held, effect)

const holdingJob = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.andThen(jobLock.held, effect)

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

const isActive = (lifecycle: Lifecycle<unknown, unknown> | Stored<unknown>): lifecycle is Active =>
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

const Row = Schema.Union([
  Schema.Struct({
    status: Schema.Literals(["waiting", "running", "finished", "done", "cancelled", "interrupted"]),
    failure: Schema.Null,
  }),
  Schema.Struct({ status: Schema.Literal("failed"), failure: Schema.String }),
])

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))

export interface PullRequestJob<O, P, F> {
  readonly pr: PullRequestRef
  readonly state: SubscriptionRef.SubscriptionRef<JobState<O, P, F>>
  fiber: Fiber.Fiber<void> | null
}

export const pullRequestJobs = Effect.fnUntraced(function* <O extends Written, P, F, S>(options: {
  readonly kind: "tour" | "agent-review"
  readonly load: (pr: PullRequestRef) => Effect.Effect<O | null, unknown>
  readonly failure: Schema.Codec<F, string>
  readonly storageFailure: () => F
  readonly toState: (state: JobState<O, P, F>) => S
  readonly backgroundSlots: number
}) {
  const sql = yield* SqlClient.SqlClient
  const scope = yield* Scope.Scope
  const jobs = new Map<string, PullRequestJob<O, P, F>>()
  const backgroundSlots = yield* Semaphore.make(options.backgroundSlots)
  const encodeFailure = Schema.encodeEffect(options.failure)
  const decodeFailure = Schema.decodeEffect(options.failure)
  const { kind } = options

  const where = (pr: PullRequestRef) =>
    sql`kind = ${kind} AND owner = ${pr.owner} AND repo = ${pr.repo} AND number = ${pr.number}`

  const storageFailed = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logWarning(`Couldn't load or save a ${kind} job`, cause)),
      Effect.mapError(options.storageFailure),
    )

  const bestEffort = <E>(effect: Effect.Effect<void, E>) =>
    effect.pipe(Effect.catch((cause) => Effect.logWarning(`Couldn't save a ${kind} job`, cause)))

  const readStored = (pr: PullRequestRef) =>
    sql`SELECT status, failure FROM pull_request_job WHERE ${where(pr)}`.pipe(
      Effect.flatMap((rows) =>
        decodeRows(rows).pipe(
          Effect.flatMap(([row]): Effect.Effect<Stored<F> | null, Schema.SchemaError> => {
            if (row === undefined) return Effect.succeed(null)

            if (row.status === "failed")
              return decodeFailure(row.failure).pipe(
                Effect.map((failure) => ({ status: "failed" as const, failure })),
              )

            return Effect.succeed({ status: row.status })
          }),
          Effect.catchTag("SchemaError", (cause) =>
            Effect.logWarning(`Couldn't read a saved ${kind} job, so it loads as idle`, cause).pipe(
              Effect.as(null),
            ),
          ),
        ),
      ),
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

  const jobFor = (pr: PullRequestRef) => {
    const key = referenceKey(pr)

    return jobsLock.step(key, {
      check: Effect.gen(function* () {
        const existing = jobs.get(key)

        if (existing !== undefined) return { kind: "existing" as const, job: existing }

        const [output, stored] = yield* storageFailed(
          Effect.all([options.load(pr), readStored(pr)], { concurrency: "unbounded" }),
        )

        return {
          kind: "new" as const,
          stored,
          loaded: transition<O, P, F>(idle, JobEvent.Load({ output, stored })),
        }
      }),
      save: (checked) =>
        checked.kind === "new" && checked.stored !== null && isActive(checked.stored)
          ? holdingJobs(bestEffort(write(pr, checked.loaded.lifecycle)).pipe(Effect.as(checked)))
          : holdingJobs(Effect.succeed(checked)),
      apply: (checked) =>
        holdingJobs(
          Effect.gen(function* () {
            if (checked.kind === "existing") return checked.job

            const job: PullRequestJob<O, P, F> = {
              pr,
              state: yield* SubscriptionRef.make(checked.loaded),
              fiber: null,
            }

            jobs.set(key, job)

            return job
          }),
        ),
    })
  }

  // WARNING: The wait stays interruptible, or a replacement cannot stop work that is already waiting to commit.
  const changeJob = <E>(
    job: PullRequestJob<O, P, F>,
    happened: Effect.Effect<JobEvent<O, P, F>, E>,
    saved: (write: Effect.Effect<void, unknown>) => Effect.Effect<void, E>,
    around: (set: Effect.Effect<void>) => Effect.Effect<void> = (set) => set,
  ) =>
    Effect.interruptible(
      jobLock.step(referenceKey(job.pr), {
        check: Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(job.state)
          const after = transition(current, yield* happened)

          return { after, changed: after !== current }
        }),
        save: ({ after, changed }) =>
          changed
            ? holdingJob(saved(write(job.pr, after.lifecycle)).pipe(Effect.as(after)))
            : holdingJob(Effect.succeed(after)),
        apply: ({ after, changed }) =>
          changed
            ? holdingJob(around(SubscriptionRef.set(job.state, after)).pipe(Effect.as(true)))
            : holdingJob(Effect.succeed(false)),
      }),
    )

  const change = <E>(
    job: PullRequestJob<O, P, F>,
    event: JobEvent<O, P, F>,
    saved: (write: Effect.Effect<void, unknown>) => Effect.Effect<void, E>,
  ) => changeJob(job, Effect.succeed(event), saved)

  const stopWork = Effect.fnUntraced(function* (job: PullRequestJob<O, P, F>) {
    const { fiber } = job

    if (fiber === null) return

    job.fiber = null
    yield* Fiber.interrupt(fiber)
  })

  const fork = Effect.fnUntraced(function* (
    job: PullRequestJob<O, P, F>,
    work: Effect.Effect<void>,
  ) {
    job.fiber = yield* work.pipe(
      Effect.ensuring(Effect.sync(() => (job.fiber = null))),
      Effect.forkIn(scope, { uninterruptible: false }),
    )
  })

  const start = Effect.fnUntraced(function* (
    pr: PullRequestRef,
    started: Effect.Effect<P>,
    work: (job: PullRequestJob<O, P, F>) => Effect.Effect<void>,
  ) {
    const job = yield* jobFor(pr)

    yield* changeJob(
      job,
      Effect.map(started, (progress) => JobEvent.Start({ progress })),
      storageFailed,
      (set) => stopWork(job).pipe(Effect.andThen(set), Effect.andThen(fork(job, work(job)))),
    )
  })

  const startInBackground = Effect.fnUntraced(function* (
    pr: PullRequestRef,
    started: Effect.Effect<P>,
    work: (job: PullRequestJob<O, P, F>) => Effect.Effect<void>,
  ) {
    const job = yield* jobFor(pr)

    const waitForSlot = backgroundSlots.withPermits(1)(
      Effect.gen(function* () {
        const initial = yield* started

        if (yield* change(job, JobEvent.TakeSlot({ progress: initial }), bestEffort))
          yield* work(job)
      }),
    )

    yield* changeJob(job, Effect.succeed(JobEvent.Queue()), storageFailed, (set) =>
      set.pipe(Effect.andThen(fork(job, waitForSlot))),
    )
  })

  const stopJob = (job: PullRequestJob<O, P, F>, onlyBackground: boolean) =>
    changeJob(job, Effect.succeed(JobEvent.Cancel({ onlyBackground })), bestEffort, (set) =>
      stopWork(job).pipe(Effect.andThen(set)),
    )

  const commit = <E>(job: PullRequestJob<O, P, F>, save: Effect.Effect<void, E>, output: O) =>
    change(job, JobEvent.Finish({ output }), (saveStatus) =>
      storageFailed(save.pipe(Effect.andThen(saveStatus), sql.withTransaction)),
    )

  const progress = (job: PullRequestJob<O, P, F>, update: (current: P) => P) =>
    SubscriptionRef.update(job.state, (current) =>
      transition(current, JobEvent.Progress({ change: update })),
    )

  const settle =
    <E>(
      job: PullRequestJob<O, P, F>,
      span: string,
      failed: (error: Option.Option<E>, progress: P) => F,
    ) =>
    <A>(work: Effect.Effect<A, E>) =>
      work.pipe(
        Effect.withSpan(span, { root: true, attributes: { pr: referenceKey(job.pr) } }),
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
