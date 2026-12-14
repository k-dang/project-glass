import { assert, it } from "@effect/vitest"
import { PullRequestRef, type TourState } from "@glass/contracts"
import { Clock, Effect, Exit, FileSystem, Layer, Scope } from "effect"
import { startFakeGitHub } from "../test/fakeGitHub"
import { type FakePullRequest, type FakePullRequestState, VIEWER } from "../test/fakePullRequest"
import { gateDeadline } from "../test/deadlines"
import { isolatedHome, savedQueue, startBackend } from "../test/harness"
import { scriptedAgentRunners } from "../test/scriptedAgentRunners"
import { until } from "../test/until"
import { Checkouts } from "./Checkouts"
import { Deadlines } from "./ServerConfig"

const answer = {
  intent: "Greet people by name.",
  chapters: [
    {
      title: "Name the greeting",
      explanation: "Use the supplied name.",
      files: [{ path: "greet.ts", summary: "Builds the greeting." }],
    },
  ],
  unplacedFiles: [],
}

const ref = (pr: FakePullRequest) =>
  new PullRequestRef({ owner: pr.owner, repo: pr.repo, number: pr.number })

type Client = Effect.Success<ReturnType<typeof startBackend>>["client"]

const tourState = (
  client: Client,
  pr: FakePullRequest,
  predicate?: (state: TourState) => boolean,
) => until(client.WatchTour({ pullRequest: ref(pr) }), predicate)

const deadline = 60_000

const emptyCheckouts = Layer.effect(
  Checkouts,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem

    return Checkouts.of({
      checkout: () => fs.makeTempDirectoryScoped({ prefix: "glass-checkout-" }).pipe(Effect.orDie),
      checkoutInto: () => Effect.die("unused"),
    })
  }),
)

const fixture = Effect.fnUntraced(function* ({ queueTours = true } = {}) {
  const home = yield* isolatedHome
  const { gated, deadlineSet, passDeadline } = yield* gateDeadline(deadline)
  const runners = yield* scriptedAgentRunners({ reply: "hold" })
  const github = yield* startFakeGitHub()

  const seed = (title: string, state: FakePullRequestState = "OPEN") =>
    github.seedPullRequest({
      title,
      state,
      base: { sha: "b0", files: { "greet.ts": "hello" } },
      head: { sha: `h-${title}`, files: { "greet.ts": "hello name" } },
      changedFiles: [
        {
          path: "greet.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          patch: "@@ -1 +1 @@\n-hello\n+hello name",
        },
      ],
    })

  const env = { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url }

  const backend = startBackend(env, home, runners.layer, undefined, emptyCheckouts)

  let serverScope = yield* Scope.make()
  yield* Effect.addFinalizer((exit) => Scope.close(serverScope, exit))

  const { client } = yield* backend.pipe(
    Effect.provideService(Scope.Scope, serverScope),
    Effect.provideService(Clock.Clock, gated),
    Effect.updateService(Deadlines, (deadlines) => ({ ...deadlines, tourMs: deadline })),
  )

  if (queueTours) yield* client.SetQueueWork({ feature: "tours", enabled: true })

  return {
    deadlineSet,
    passDeadline,
    runners,
    seed,
    client,
    answer: runners.release({ answer }),
    restart: Effect.gen(function* () {
      yield* Scope.close(serverScope, Exit.void)
      serverScope = yield* Scope.make()

      return (yield* backend.pipe(Effect.provideService(Scope.Scope, serverScope))).client
    }),
  }
})

const hasTour = (state: TourState) => state.tour !== null

const idle: TourState = { tour: null, job: { status: "idle" } }

const cancelled: TourState = { tour: null, job: { status: "cancelled" } }

it.live(
  "writes no Tour for the Queue until Tours are turned on, then only for open PRs added after",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ queueTours: false })
      yield* f.answer
      const before = f.seed("Greet")
      yield* f.client.AddToQueue({ references: [ref(before)] })

      assert.isFalse(yield* f.client.GetQueueWork({ feature: "tours" }))
      assert.deepStrictEqual(yield* tourState(f.client, before), idle)

      yield* f.client.SetQueueWork({ feature: "tours", enabled: true })
      const after = f.seed("Wave")
      const finished = [f.seed("Merged", "MERGED"), f.seed("Closed", "CLOSED")]
      yield* f.client.AddToQueue({ references: [...finished, after].map(ref) })

      assert.isNotNull((yield* tourState(f.client, after, hasTour)).tour)
      assert.deepStrictEqual(yield* tourState(f.client, before), idle)

      for (const pr of finished) assert.deepStrictEqual(yield* tourState(f.client, pr), idle)

      assert.lengthOf(f.runners.runs, 1)
    }),
)

it.live("turning Tours off cancels the Queue's Tours but not one the user started", () =>
  Effect.gen(function* () {
    const f = yield* fixture()
    const queued = ["Greet", "Wave", "Fibers"].map((title) => f.seed(title))
    const opened = f.seed("Opened")
    yield* f.client.AddToQueue({ references: queued.map(ref) })
    yield* f.client.WriteTour({
      pullRequest: ref(opened),
      revision: (yield* f.client.LoadPullRequest({ pullRequest: ref(opened) })).revision,
    })
    yield* f.runners.ran(3)

    yield* f.client.SetQueueWork({ feature: "tours", enabled: false })

    for (const pr of queued) assert.deepStrictEqual(yield* tourState(f.client, pr), cancelled)

    yield* f.answer
    assert.isNotNull((yield* tourState(f.client, opened, hasTour)).tour)
    assert.lengthOf(f.runners.runs, 3)
  }),
)

it.live(
  "writes the Queue's Tours two at a time, starting a waiting Tour's timeout only once a slot is free",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture()
      const prs = ["Greet", "Wave", "Fibers"].map((title) => f.seed(title))
      yield* f.client.AddToQueue({ references: prs.map(ref) })

      yield* f.runners.ran(2)
      const states = yield* Effect.forEach(prs, (pr) => tourState(f.client, pr))
      assert.deepStrictEqual(
        states.map(({ job }) => job.status),
        ["writing", "writing", "waiting"],
      )
      yield* f.deadlineSet
      yield* f.deadlineSet
      yield* f.passDeadline
      yield* f.passDeadline
      assert.isAbove(yield* f.deadlineSet, 0)
      yield* f.runners.ran(3)
      yield* f.passDeadline

      const failed = yield* Effect.forEach(
        prs,
        (pr) => tourState(f.client, pr, (state) => state.job.status === "failed"),
        { concurrency: "unbounded" },
      )

      assert.deepStrictEqual(
        failed.map(({ job }) => (job.status === "failed" ? job.reason.reason : job.status)),
        ["timeout", "timeout", "timeout"],
      )

      const lastQueued = prs.at(-1)!
      assert.isTrue(f.runners.runs.some(({ task }) => task.prompt.includes(lastQueued.title)))
    }),
)

it.live("cancels the Tour of a PR leaving the Queue and starts the next one waiting", () =>
  Effect.gen(function* () {
    const f = yield* fixture()
    const [removed, reviewed, next] = ["Greet", "Wave", "Fibers"].map((title) => f.seed(title))
    yield* f.client.AddToQueue({ references: [ref(removed!), ref(reviewed!), ref(next!)] })
    yield* f.runners.ran(2)
    assert.isTrue(f.runners.runs.some(({ task }) => task.prompt.includes(removed!.title)))

    yield* f.client.RemoveFromQueue({ reference: ref(removed!) })
    assert.deepStrictEqual(yield* tourState(f.client, removed!), cancelled)
    yield* f.runners.interrupted(1)
    yield* f.runners.ran(3)

    const opened = yield* f.client.LoadPullRequest({ pullRequest: ref(reviewed!) })
    yield* f.client.SubmitReview({
      pullRequestId: opened.pullRequest.id,
      revision: opened.revision,
      decision: "approve",
      summary: "",
    })
    assert.deepStrictEqual(yield* tourState(f.client, reviewed!), cancelled)

    yield* f.answer
    assert.isNotNull((yield* tourState(f.client, next!, hasTour)).tour)
  }),
)

it.live(
  "leaves an outdated Tour alone and, after a restart, writes only for newly queued PRs",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture()
      yield* f.answer
      const written = f.seed("Greet")
      yield* f.client.AddToQueue({ references: [ref(written)] })
      const before = yield* tourState(f.client, written, hasTour)

      written.push({ head: { sha: "h-pushed", files: { "greet.ts": "hello again" } } })
      yield* f.client.RefreshQueue()
      assert.strictEqual((yield* savedQueue(f.client))[0]?.revision?.head, written.head.sha)

      yield* f.runners.configure({ reply: "hold" })
      const interrupted = f.seed("Wave")
      yield* f.client.AddToQueue({ references: [ref(interrupted)] })
      yield* tourState(f.client, interrupted, (state) => state.job.status === "writing")

      yield* f.runners.configure({ reply: { answer } })
      const client = yield* f.restart
      const added = f.seed("Fibers")
      yield* client.AddToQueue({ references: [ref(added)] })

      assert.isNotNull((yield* tourState(client, added, hasTour)).tour)
      assert.deepStrictEqual(yield* tourState(client, interrupted), {
        tour: null,
        job: { status: "interrupted" },
      })
      assert.deepStrictEqual(yield* tourState(client, written), before)
    }),
)
