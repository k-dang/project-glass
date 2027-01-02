import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { TestClock } from "effect/testing"
import { SqlClient } from "effect/sql"
import { fixedSettings } from "../test/fixedSettings"
import { until } from "../test/until"
import { AgentReviews } from "./AgentReviews"
import { GitHubClient } from "./github/GitHubClient"
import { migrationLoader } from "./Migrations"
import { ReviewQueue } from "./ReviewQueue"
import { Tours } from "./Tours"
import { assert, it } from "@effect/vitest"
import {
  PullRequestRef,
  PullRequestSummary,
  type ReviewQueue as SavedQueue,
  Revision,
  GitHubUnavailable,
  defaultHarnessSettings,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { eventually } from "../test/eventually"
import { type FakeGitHub, startFakeGitHub } from "../test/fakeGitHub"
import { type FakePullRequest, VIEWER } from "../test/fakePullRequest"
import {
  isolatedHome,
  openPullRequest,
  restartableBackend,
  savedReviewQueue,
  startBackend,
} from "../test/harness"

const base = { sha: "b0", files: {} }

const head = { sha: "h1", files: {} }

const ref = (pr: FakePullRequest) =>
  new PullRequestRef({ owner: pr.owner, repo: pr.repo, number: pr.number })

const missing = (owner: string, repo: string, number: number) =>
  new PullRequestRef({ owner, repo, number })

const titles = (queue: SavedQueue) => queue.map((queued) => queued.pullRequest.title)

const startSignedIn = Effect.gen(function* () {
  const github = yield* startFakeGitHub()
  const env = { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url }

  return { github, env, start: startBackend(env) }
})

it.live("queues PRs GitHub finds in the order added, once each, across restarts", () =>
  Effect.gen(function* () {
    const { github, env } = yield* startSignedIn

    const greet = github.seedPullRequest({
      owner: "octo-org",
      repo: "glass",
      title: "Greet the world",
      author: "hubot",
      checks: "FAILURE",
      updatedAt: "2026-03-01T10:00:00Z",
      base,
      head,
    })

    const wave = github.seedPullRequest({
      owner: "mona",
      repo: "elsewhere",
      title: "Wave",
      base,
      head,
    })

    const fibers = github.seedPullRequest({
      owner: "effect-ts",
      repo: "effect",
      title: "Fibers",
      base,
      head,
    })

    const { client, restart } = yield* restartableBackend(env, yield* isolatedHome)
    assert.deepStrictEqual(yield* savedReviewQueue(client), [])

    const first = yield* client.AddToReviewQueue({
      references: [ref(greet), missing("octo-org", "glass", 999), missing("nobody", "nothing", 1)],
    })

    assert.deepStrictEqual(first.added, [ref(greet)])
    assert.deepStrictEqual(first.alreadyQueued, [])
    assert.deepStrictEqual(first.notFound, [
      missing("octo-org", "glass", 999),
      missing("nobody", "nothing", 1),
    ])
    assert.deepStrictEqual(
      (yield* savedReviewQueue(client))[0]?.pullRequest,
      new PullRequestSummary({
        ref: ref(greet),
        url: greet.url,
        title: "Greet the world",
        author: "hubot",
        isDraft: false,
        checks: "failing",
        updatedAt: DateTime.makeUnsafe("2026-03-01T10:00:00Z"),
      }),
    )

    const shouted = missing("OCTO-ORG", "Glass", greet.number)
    const second = yield* client.AddToReviewQueue({ references: [ref(wave), shouted, ref(fibers)] })

    assert.deepStrictEqual(second.added, [ref(wave), ref(fibers)])
    assert.deepStrictEqual(second.alreadyQueued, [shouted])
    assert.deepStrictEqual(titles(yield* savedReviewQueue(client)), [
      "Greet the world",
      "Wave",
      "Fibers",
    ])

    const restarted = (yield* restart).client
    assert.deepStrictEqual(titles(yield* savedReviewQueue(restarted)), [
      "Greet the world",
      "Wave",
      "Fibers",
    ])
  }),
)

it.live("queues a PR after every one already queued, however soon after a big paste", () =>
  Effect.gen(function* () {
    const { github, start } = yield* startSignedIn

    const pasted = Array.from({ length: 200 }, (_, index) =>
      github.seedPullRequest({ title: `Pasted ${index}`, base, head }),
    )

    const later = github.seedPullRequest({ title: "Later", base, head })
    const { client } = yield* start
    yield* client.AddToReviewQueue({ references: pasted.map(ref) })
    yield* client.AddToReviewQueue({ references: [ref(later)] })

    assert.deepStrictEqual(titles(yield* savedReviewQueue(client)), [
      ...pasted.map((pr) => pr.title),
      "Later",
    ])
  }),
)

it.live("puts a removed PR back in its old place, even after more were added", () =>
  Effect.gen(function* () {
    const { github, start } = yield* startSignedIn

    const [greet, wave, fibers] = ["Greet", "Wave", "Fibers"].map((title) =>
      github.seedPullRequest({ title, base, head }),
    )

    const { client } = yield* start
    yield* client.AddToReviewQueue({ references: [ref(greet!), ref(wave!)] })

    const next = yield* Stream.toPull(client.WatchReviewQueue().pipe(Stream.map(titles)))

    assert.deepStrictEqual(yield* next, [["Greet", "Wave"]])
    yield* client.AddToReviewQueue({ references: [ref(wave!)] })

    const removed = yield* client.RemoveFromReviewQueue({ reference: ref(greet!) })
    assert.deepStrictEqual(yield* next, [["Wave"]])
    yield* client.AddToReviewQueue({ references: [ref(fibers!)] })
    assert.deepStrictEqual(yield* next, [["Wave", "Fibers"]])

    yield* client.RestoreToReviewQueue({ queued: removed! })
    assert.deepStrictEqual(yield* next, [["Greet", "Wave", "Fibers"]])
  }),
)

it.live(
  "refreshes queued PRs from GitHub, keeping the last known row of one GitHub won't give",
  () =>
    Effect.gen(function* () {
      let failQueueReads = false

      const github = yield* startFakeGitHub({
        beforeRequest: ({ graphql }) =>
          failQueueReads && graphql?.operationName === "QueuedPullRequests" ? 502 : undefined,
      })

      const start = startBackend({ GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url })

      const merged = github.seedPullRequest({ owner: "octo-org", title: "Merge me", base, head })
      const closed = github.seedPullRequest({ owner: "octo-org", title: "Close me", base, head })
      const drafted = github.seedPullRequest({ owner: "octo-org", title: "Draft me", base, head })

      const locked = github.seedPullRequest({
        owner: "saml-org",
        repo: "secret",
        title: "Locked",
        base,
        head,
      })

      const { client } = yield* start
      yield* client.AddToReviewQueue({ references: [merged, closed, drafted, locked].map(ref) })

      merged.edit({ state: "MERGED" })
      closed.edit({ state: "CLOSED" })
      drafted.edit({ isDraft: true })
      github.unavailableRepositories.add("saml-org/secret")

      yield* client.RefreshReviewQueue()
      assert.deepStrictEqual(
        (yield* savedReviewQueue(client)).map(({ pullRequest, state, problem }) => [
          pullRequest.title,
          state,
          pullRequest.isDraft,
          problem !== null,
        ]),
        [
          ["Merge me", "merged", false, false],
          ["Close me", "closed", false, false],
          ["Draft me", "draft", true, false],
          ["Locked", "open", false, true],
        ],
      )
      github.unavailableRepositories.delete("saml-org/secret")
      yield* client.RefreshReviewQueue()
      assert.deepStrictEqual(
        (yield* savedReviewQueue(client)).map(({ problem }) => problem),
        [null, null, null, null],
      )

      github.timingOutRepositories.add("saml-org/secret")
      const timedOut = yield* client.RefreshReviewQueue().pipe(Effect.flip)
      assert.strictEqual(timedOut._tag, "GitHubUnavailable")
      assert.deepStrictEqual(
        (yield* savedReviewQueue(client)).map(({ problem }) => problem),
        [null, null, null, null],
      )
      github.timingOutRepositories.clear()

      failQueueReads = true
      const failure = yield* client.RefreshReviewQueue().pipe(Effect.flip)
      assert.strictEqual(failure._tag, "GitHubUnavailable")
    }),
)

it.live(
  "marks PRs opened since they were queued, not just loaded, and takes a PR out once a Review is submitted",
  () =>
    Effect.gen(function* () {
      const { github, start } = yield* startSignedIn
      const earlier = github.seedPullRequest({ title: "Opened before queuing", base, head })
      const later = github.seedPullRequest({ title: "Opened after queuing", base, head })
      const { client } = yield* start
      yield* openPullRequest(client, ref(earlier))
      yield* client.AddToReviewQueue({ references: [ref(earlier), ref(later)] })
      yield* client.LoadPullRequest({ pullRequest: ref(earlier) })
      const opened = yield* openPullRequest(client, ref(later))

      assert.deepStrictEqual(
        (yield* savedReviewQueue(client)).map(({ pullRequest, openedSinceQueued }) => [
          pullRequest.title,
          openedSinceQueued,
        ]),
        [
          ["Opened before queuing", false],
          ["Opened after queuing", true],
        ],
      )

      yield* client.SubmitReview({
        pullRequestId: opened.pullRequest.id,
        revision: opened.revision,
        decision: "approve",
        summary: "",
      })
      assert.deepStrictEqual(titles(yield* savedReviewQueue(client)), ["Opened before queuing"])
    }),
)

const operations = (github: FakeGitHub) =>
  github.graphQLRequests.map(({ operationName }) => operationName)

const pullRequestReads = (github: FakeGitHub) =>
  operations(github).filter((name) => name === "PullRequest").length

it.live(
  "opens a queued PR from the read Glass started when it was queued, and reads it from GitHub when opened again",
  () =>
    Effect.gen(function* () {
      const { github, start } = yield* startSignedIn

      const pr = github.seedPullRequest({
        title: "Read ahead",
        base,
        head: { ...head, files: { "index.ts": "hi" } },
        changedFiles: [{ path: "index.ts", status: "added", additions: 1 }],
      })

      const { client } = yield* start
      yield* client.AddToReviewQueue({ references: [ref(pr)] })
      yield* eventually(Effect.sync(() => assert.include(operations(github), "PullRequest")))

      const workspace = yield* client.LoadPullRequest({ pullRequest: ref(pr) })

      assert.strictEqual(workspace.pullRequest.title, "Read ahead")
      assert.strictEqual(pullRequestReads(github), 1)

      pr.viewedPaths.add("index.ts")
      const reopened = yield* client.LoadPullRequest({ pullRequest: ref(pr) })

      assert.deepStrictEqual(reopened.viewedPaths, ["index.ts"])
      assert.deepStrictEqual(reopened.updatedAt, workspace.updatedAt)
      assert.strictEqual(pullRequestReads(github), 2)
    }),
)

it.live("reads a queued PR ahead again once the Review queue sees it changed", () =>
  Effect.gen(function* () {
    const { github, start } = yield* startSignedIn
    const pr = github.seedPullRequest({ title: "Pushed to", base, head })
    const { client } = yield* start
    yield* client.AddToReviewQueue({ references: [ref(pr)] })
    yield* eventually(Effect.sync(() => assert.include(operations(github), "PullRequestRevision")))
    pr.push({ head: { sha: "h2", files: {} } })
    yield* client.RefreshReviewQueue()
    yield* eventually(Effect.sync(() => assert.strictEqual(pullRequestReads(github), 2)))

    const workspace = yield* client.LoadPullRequest({ pullRequest: ref(pr) })

    assert.strictEqual(workspace.revision.head, "h2")
    assert.strictEqual(pullRequestReads(github), 2)
  }),
)

const lookedUp = (reference: PullRequestRef, headSha: string, updatedAt: DateTime.Utc) => ({
  id: "pr",
  summary: new PullRequestSummary({
    ref: reference,
    url: "https://github.com/octo/glass/pull/1",
    title: "First",
    author: "hubot",
    isDraft: false,
    checks: "failing",
    updatedAt,
  }),
  revision: new Revision({ base: "base", head: headSha }),
  state: "open" as const,
  closedAt: null,
  mergedAt: null,
})

const queueReading = (queuedPullRequests: GitHubClient["Service"]["queuedPullRequests"]) =>
  ReviewQueue.layer.pipe(
    Layer.provide(fixedSettings(defaultHarnessSettings)),
    Layer.provide(Layer.mock(GitHubClient)({ queuedPullRequests })),
    Layer.provide(Layer.mock(Tours)({ cancel: () => Effect.void })),
    Layer.provide(Layer.mock(AgentReviews)({ cancel: () => Effect.void })),
    Layer.provideMerge(
      SqliteMigrator.layer({ loader: migrationLoader }).pipe(
        Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
      ),
    ),
  )

it.effect(
  "shares active Review queue refreshes, recovers after failure and leaves passive readers idle",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const reference = missing("octo", "glass", 1)

      const updatedAt = yield* DateTime.now

      let calls = 0

      const lookup = Effect.gen(function* () {
        calls++

        if (calls === 2) {
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(release)
        }

        if (calls === 3) return yield* new GitHubUnavailable({ message: "offline" })

        return [lookedUp(reference, calls < 4 ? "h1" : "h2", updatedAt)]
      })

      yield* Effect.gen(function* () {
        const queue = yield* ReviewQueue
        const sql = yield* SqlClient.SqlClient
        yield* queue.add([reference])
        const changes = sql<{ total: number }>`SELECT total_changes() AS total`
        const before = yield* changes
        const seen: SavedQueue[] = []

        const updated = yield* until(
          queue.watch().pipe(
            Stream.tap((rows) =>
              Effect.sync(() => {
                seen.push(rows)
              }),
            ),
          ),
          (rows) => rows[0]?.revision?.head === "h2",
          "updated Review queue revision",
        ).pipe(Effect.forkChild)

        yield* TestClock.adjust("1 minute")
        assert.strictEqual(calls, 1)
        assert.strictEqual(yield* queue.saved(), seen[0])

        const failed = yield* until(
          queue.watchRefresh(),
          (problem) => problem !== null,
          "Review queue refresh failure",
        ).pipe(Effect.forkChild)

        yield* Deferred.await(started)
        const second = yield* queue.watchRefresh().pipe(Stream.runDrain, Effect.forkChild)
        const manual = yield* Effect.forkChild(queue.refresh())
        yield* TestClock.adjust("1 second")
        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(manual)
        assert.strictEqual(calls, 2)
        assert.deepStrictEqual(yield* changes, before)
        yield* TestClock.adjust("30 seconds")
        assert.strictEqual((yield* Fiber.join(failed))?._tag, "GitHubUnavailable")
        assert.strictEqual((yield* until(queue.watchRefresh()))?._tag, "GitHubUnavailable")
        yield* TestClock.adjust("1 second")
        yield* Fiber.interrupt(second)
        assert.strictEqual(calls, 3)
        assert.strictEqual(yield* queue.saved(), seen[0])
        yield* until(queue.watchRefresh(), (problem) => problem === null, "ReviewQueue recovery")
        yield* Fiber.join(updated)
        assert.strictEqual(seen.length, 2)
        assert.strictEqual(calls, 4)
        yield* until(queue.watchRefresh())
        yield* TestClock.adjust("1 minute")
        assert.strictEqual(calls, 4)
      }).pipe(Effect.provide(queueReading(() => lookup)))
    }),
)

it.effect("keeps updating, marks opened and removes a queued PR whose repository was renamed", () =>
  Effect.gen(function* () {
    const before = missing("octo", "glass", 1)
    const after = missing("octo", "looking-glass", 1)
    const updatedAt = yield* DateTime.now
    const onGitHub = { ref: before, head: "h1" }

    const lookup = (references: ReadonlyArray<PullRequestRef>) =>
      Effect.sync(() => references.map(() => lookedUp(onGitHub.ref, onGitHub.head, updatedAt)))

    yield* Effect.gen(function* () {
      const queue = yield* ReviewQueue
      yield* queue.add([before])

      onGitHub.ref = after
      yield* queue.refresh()
      onGitHub.head = "h2"
      yield* queue.refresh()
      yield* queue.opened(after)

      assert.deepStrictEqual(
        (yield* queue.saved()).map(({ pullRequest, revision, openedSinceQueued }) => [
          pullRequest.ref,
          revision?.head,
          openedSinceQueued,
        ]),
        [[after, "h2", true]],
      )
      assert.deepStrictEqual((yield* queue.add([before])).alreadyQueued, [before])

      yield* queue.remove(after)
      assert.deepStrictEqual(yield* queue.saved(), [])
    }).pipe(Effect.provide(queueReading(lookup)))
  }),
)

it.effect("keeps a queued PR as it was when its name now belongs to another PR", () =>
  Effect.gen(function* () {
    const reference = missing("octo", "glass", 1)
    const queued = lookedUp(reference, "h1", yield* DateTime.now)
    const answers = { now: queued }

    yield* Effect.gen(function* () {
      const queue = yield* ReviewQueue
      yield* queue.add([reference])

      answers.now = { ...lookedUp(reference, "h2", queued.summary.updatedAt), id: "another" }
      yield* queue.refresh()

      assert.deepStrictEqual(
        (yield* queue.saved()).map(({ id, revision, problem }) => [
          id,
          revision?.head,
          problem?._tag,
        ]),
        [["pr", "h1", "GitHubUnavailable"]],
      )
    }).pipe(Effect.provide(queueReading(() => Effect.sync(() => [answers.now]))))
  }),
)
