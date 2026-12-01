import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, describe, it } from "@effect/vitest"
import { PullRequestRef } from "@glass/contracts"
import { DateTime, Deferred, Effect, Exit, Layer, Option, Schema, Scope, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { migrationLoader } from "./Migrations"
import {
  idle,
  JobEvent,
  type JobState,
  type Lifecycle,
  pullRequestJobs,
  type Stored,
  transition,
} from "./pullRequestJobs"
import { wideEvents } from "./wideEvents"

interface Output {
  readonly label: string
  readonly writtenAt: DateTime.Utc
}

interface Progress {
  readonly label: string
}

type State = JobState<Output, Progress, string>

const outputOf = (label: string, minute = 0): Output => ({
  label,
  writtenAt: DateTime.makeUnsafe(minute * 60_000),
})

const prNumbered = (number: number) =>
  new PullRequestRef({ owner: "octo-org", repo: "hello-world", number })

const pr = prNumbered(1)

const progress: Progress = { label: "working" }

const stateOf = (lifecycle: Lifecycle<Progress, string>, output: Output | null = null): State => ({
  output,
  lifecycle,
})

const running = (background = false) => stateOf({ status: "running", background, progress })

type Event = JobEvent<Output, Progress, string>

const loaded = (stored: Stored<string> | null) =>
  transition<Output, Progress, string>(idle, JobEvent.Load({ output: null, stored })).lifecycle

const queued = (state: State) => transition(state, JobEvent.Queue()).lifecycle.status

describe("transition", () => {
  it("turns a job a quit Glass left waiting or running into an interrupted one", () => {
    assert.deepStrictEqual(loaded({ status: "waiting" }), { status: "interrupted" })
    assert.deepStrictEqual(loaded({ status: "running" }), { status: "interrupted" })
    assert.deepStrictEqual(loaded({ status: "cancelled" }), { status: "cancelled" })
    assert.deepStrictEqual(loaded({ status: "failed", failure: "broke" }), {
      status: "failed",
      failure: "broke",
    })
    assert.deepStrictEqual(loaded(null), { status: "idle" })
  })

  it("keeps the earlier output of a cancelled rewrite without reporting it finished", () => {
    const earlier = outputOf("earlier")
    const rewriting = transition(stateOf({ status: "done" }, earlier), JobEvent.Start({ progress }))
    const cancelled = transition(rewriting, JobEvent.Cancel({ onlyBackground: false }))

    assert.deepStrictEqual(cancelled, stateOf({ status: "cancelled" }, earlier))
    assert.strictEqual(
      transition(cancelled, JobEvent.Finish({ output: outputOf("late") })),
      cancelled,
    )
  })

  it("queues only a job with no output and nothing waiting or running", () => {
    assert.strictEqual(queued(idle), "waiting")
    assert.strictEqual(queued(stateOf({ status: "cancelled" })), "waiting")
    assert.strictEqual(queued(stateOf({ status: "interrupted" })), "waiting")
    assert.strictEqual(queued(stateOf({ status: "failed", failure: "broke" })), "waiting")
    assert.strictEqual(queued(stateOf({ status: "finished" }, outputOf("saved"))), "finished")
    assert.strictEqual(queued(running()), "running")
  })

  it("cancels only background work when background work is turned off", () => {
    const cancelBackground = JobEvent.Cancel({ onlyBackground: true })

    assert.strictEqual(transition(running(), cancelBackground).lifecycle.status, "running")
    assert.strictEqual(transition(running(true), cancelBackground).lifecycle.status, "cancelled")
    assert.strictEqual(
      transition(stateOf({ status: "waiting" }), cancelBackground).lifecycle.status,
      "cancelled",
    )
  })

  it("marks done only the finished output it names", () => {
    const finished = stateOf({ status: "finished" }, outputOf("saved", 5))

    assert.strictEqual(
      transition(finished, JobEvent.MarkDone({ writtenAt: DateTime.makeUnsafe(0) })),
      finished,
    )
    assert.strictEqual(
      transition(finished, JobEvent.MarkDone({ writtenAt: outputOf("saved", 5).writtenAt }))
        .lifecycle.status,
      "done",
    )
  })

  it("ends only running work as finished or failed", () => {
    const failed: Event = JobEvent.Fail({
      failure: ({ label }: Progress) => `failed while ${label}`,
    })

    assert.deepStrictEqual(transition(running(), failed).lifecycle, {
      status: "failed",
      failure: "failed while working",
    })
    assert.strictEqual(
      transition(stateOf({ status: "waiting" }), failed).lifecycle.status,
      "waiting",
    )
    assert.deepStrictEqual(
      transition(running(), JobEvent.Finish({ output: outputOf("saved") })),
      stateOf({ status: "finished" }, outputOf("saved")),
    )
  })
})

const database = SqliteMigrator.layer({ loader: migrationLoader }).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
)

const makeJobs = pullRequestJobs({
  kind: "tour",
  load: (): Effect.Effect<Output | null, string> => Effect.succeed(null),
  failure: Schema.String,
  storageFailure: () => "storage",
  toState: (state: State) => state,
  backgroundSlots: 1,
})

type Jobs = Effect.Success<typeof makeJobs>

const until = (jobs: Jobs, of: PullRequestRef, status: string) =>
  jobs.watch(of).pipe(
    Stream.filter(({ lifecycle }) => lifecycle.status === status),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

const statusOf = (jobs: Jobs, of: PullRequestRef) =>
  jobs.watch(of).pipe(
    Stream.runHead,
    Effect.map((state) => Option.getOrThrow(state).lifecycle.status),
  )

const neverUntilInterrupted = Effect.gen(function* () {
  const started = yield* Deferred.make<void>()
  const interrupted = yield* Deferred.make<void>()

  return {
    started,
    interrupted,
    work: Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
    ),
  }
})

it.live("replaces work that waits to commit while the replacement holds the lock", () =>
  Effect.gen(function* () {
    const jobs = yield* makeJobs
    const replacing = yield* Deferred.make<void>()
    const first = yield* Deferred.make<void>()

    yield* jobs.start(pr, Effect.succeed(progress), (job) =>
      Deferred.await(replacing).pipe(
        Effect.andThen(jobs.commit(job, Effect.void, outputOf("first")).pipe(Effect.orDie)),
        Effect.asVoid,
        Effect.onInterrupt(() => Deferred.succeed(first, undefined)),
      ),
    )

    yield* jobs.start(
      pr,
      Deferred.succeed(replacing, undefined).pipe(
        Effect.andThen(Effect.yieldNow),
        Effect.as(progress),
      ),
      (job) => jobs.commit(job, Effect.void, outputOf("second")).pipe(Effect.orDie, Effect.asVoid),
    )

    yield* Deferred.await(first)

    assert.strictEqual((yield* until(jobs, pr, "finished")).output?.label, "second")
  }).pipe(Effect.scoped, Effect.provide(database)),
)

it.live("replaces uninterruptible work once it waits to commit behind the replacement", () =>
  Effect.gen(function* () {
    const jobs = yield* makeJobs
    const replacing = yield* Deferred.make<void>()
    const first = yield* Deferred.make<void>()

    yield* jobs.start(pr, Effect.succeed(progress), (job) =>
      Deferred.await(replacing).pipe(
        Effect.andThen(jobs.commit(job, Effect.void, outputOf("first")).pipe(Effect.orDie)),
        Effect.asVoid,
        Effect.onInterrupt(() => Deferred.succeed(first, undefined)),
        Effect.uninterruptible,
      ),
    )

    yield* jobs.start(
      pr,
      Deferred.succeed(replacing, undefined).pipe(
        Effect.andThen(Effect.yieldNow),
        Effect.as(progress),
      ),
      (job) => jobs.commit(job, Effect.void, outputOf("second")).pipe(Effect.orDie, Effect.asVoid),
    )

    yield* Deferred.await(first)

    assert.strictEqual((yield* until(jobs, pr, "finished")).output?.label, "second")
  }).pipe(Effect.scoped, Effect.provide(database)),
)

it.live("turning off background work cancels waiting and running background jobs only", () =>
  Effect.gen(function* () {
    const jobs = yield* makeJobs
    const runningWork = yield* neverUntilInterrupted
    const waitingWork = yield* neverUntilInterrupted
    const manualWork = yield* neverUntilInterrupted

    yield* jobs.startInBackground(prNumbered(2), Effect.succeed(progress), () => runningWork.work)
    yield* until(jobs, prNumbered(2), "running")
    yield* jobs.startInBackground(prNumbered(3), Effect.succeed(progress), () => waitingWork.work)
    assert.strictEqual(yield* statusOf(jobs, prNumbered(3)), "waiting")
    yield* jobs.start(prNumbered(4), Effect.succeed(progress), () => manualWork.work)
    yield* Deferred.await(runningWork.started)
    yield* Deferred.await(manualWork.started)

    yield* jobs.stopBackground()
    yield* Deferred.await(runningWork.interrupted)

    assert.strictEqual(yield* statusOf(jobs, prNumbered(2)), "cancelled")
    assert.strictEqual(yield* statusOf(jobs, prNumbered(3)), "cancelled")
    assert.strictEqual(yield* statusOf(jobs, prNumbered(4)), "running")
  }).pipe(Effect.scoped, Effect.provide(database)),
)

it.live("keeps a cancelled job cancelled and a job Glass quit during interrupted", () =>
  Effect.gen(function* () {
    const cancelledWork = yield* neverUntilInterrupted
    const quitWork = yield* neverUntilInterrupted
    const scope = yield* Scope.make()

    const jobs = yield* makeJobs.pipe(Effect.provideService(Scope.Scope, scope))
    yield* jobs.start(prNumbered(2), Effect.succeed(progress), () => cancelledWork.work)
    yield* jobs.startInBackground(prNumbered(3), Effect.succeed(progress), () => quitWork.work)
    yield* Deferred.await(cancelledWork.started)
    yield* Deferred.await(quitWork.started)

    yield* jobs.stop(prNumbered(2))
    yield* Deferred.await(cancelledWork.interrupted)
    yield* Scope.close(scope, Exit.void)
    yield* Deferred.await(quitWork.interrupted)

    const restarted = yield* makeJobs

    assert.strictEqual(yield* statusOf(restarted, prNumbered(2)), "cancelled")
    assert.strictEqual(yield* statusOf(restarted, prNumbered(3)), "interrupted")
  }).pipe(Effect.scoped, Effect.provide(database)),
)

it.live("loads a saved job it can no longer read as interrupted, so the PR can run again", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO pull_request_job (kind, owner, repo, number, status, failure)
      VALUES ('tour', ${pr.owner}, ${pr.repo}, ${pr.number}, 'retired', NULL)
    `
    const jobs = yield* makeJobs

    assert.strictEqual(yield* statusOf(jobs, pr), "interrupted")
  }).pipe(Effect.scoped, Effect.provide(database)),
)

const JobUnit = Schema.Struct({
  level: Schema.String,
  event: Schema.String,
  pr: Schema.String,
  error: Schema.Struct({ tag: Schema.String, message: Schema.String }),
})

const decodeJobUnit = Schema.decodeUnknownSync(Schema.fromJsonString(JobUnit))

it.live("records an unexpected defect on the job's unit and settles to a safe failure", () =>
  Effect.gen(function* () {
    const lines: Array<typeof JobUnit.Type> = []

    yield* Effect.gen(function* () {
      const jobs = yield* makeJobs
      yield* jobs.start(pr, Effect.succeed(progress), (job) =>
        Effect.die(new Error("Unexpected job failure")).pipe(
          jobs.settle(job, "Tour", (error: Option.Option<string>, current) => {
            assert.isTrue(Option.isNone(error))

            return `failed while ${current.label}`
          }),
        ),
      )
      const settled = yield* until(jobs, pr, "failed")
      assert.deepStrictEqual(settled.lifecycle, {
        status: "failed",
        failure: "failed while working",
      })
    }).pipe(Effect.provide(wideEvents("backend", (line) => lines.push(decodeJobUnit(line)))))

    const [unit] = lines

    assert.strictEqual(lines.length, 1)
    assert.include(unit, { level: "ERROR", event: "Tour", pr: "octo-org/hello-world#1" })
    assert.strictEqual(unit?.error.tag, "Defect")
    assert.include(unit?.error.message, "Unexpected job failure")
  }).pipe(Effect.scoped, Effect.provide(database)),
)
