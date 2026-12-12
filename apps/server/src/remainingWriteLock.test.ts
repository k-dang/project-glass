import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import {
  Check,
  FollowedRepository,
  PullRequestRef,
  PullRequestSummary,
  QueuedPullRequest,
  Revision,
} from "@glass/contracts"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Queue as EffectQueue,
  Redacted,
  Stream,
} from "effect"
import { SqlClient } from "effect/sql"
import { AgentReviews } from "./AgentReviews"
import { EventLog } from "./EventLog"
import { GitHubClient } from "./github/GitHubClient"
import { migrationLoader } from "./Migrations"
import { PullRequestMirror } from "./PullRequestMirror"
import { Queue } from "./Queue"
import { ServerConfig } from "./ServerConfig"
import { SettingsStore } from "./SettingsStore"
import { Tours } from "./Tours"
import { signalingSqlClient } from "../test/signalingSqlClient"

const signaled = (statement: RegExp, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const innerContext = yield* Layer.build(SqliteClient.layer({ filename: ":memory:" }))
    const inner = Layer.succeed(SqlClient.SqlClient, Context.get(innerContext, SqlClient.SqlClient))

    yield* Layer.build(SqliteMigrator.layer({ loader: migrationLoader }).pipe(Layer.provide(inner)))

    return signalingSqlClient(statement, reached).pipe(Layer.provide(inner))
  })

const interruptedAt = <A, E>(effect: Effect.Effect<A, E>, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect)

    yield* Deferred.await(reached)
    yield* Fiber.interrupt(fiber)

    return yield* Fiber.await(fiber)
  })

const temporaryDirectory = Effect.promise(() => mkdtemp(join(tmpdir(), "glass-write-lock-")))

const serverConfig = (home: string) =>
  Layer.succeed(ServerConfig, {
    port: 0,
    token: Redacted.make("test-launch-token"),
    allowedOrigins: new Set<string>(),
    githubApiUrl: "http://127.0.0.1",
    agentHostBundle: "agentHost.mjs",
    gitRemote: "https://github.com",
    dataDirectory: home,
    homeDirectory: home,
    logFile: join(home, "backend.log"),
  })

const updatedAt = Effect.fromOption(DateTime.make("2026-03-01T10:00:00.000Z"))

it.effect("keeps a queued PR in the Queue when interrupted after its commit", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* signaled(/^COMMIT$/, reached)
    const home = yield* temporaryDirectory
    const at = yield* updatedAt
    const ref = new PullRequestRef({ owner: "octo", repo: "glass", number: 1 })

    const lookedUp = {
      id: "pr-1",
      summary: new PullRequestSummary({
        ref,
        url: "https://github.com/octo/glass/pull/1",
        title: "Greet",
        author: "hubot",
        isDraft: false,
        checks: "failing",
        updatedAt: at,
      }),
      state: "open" as const,
      revision: new Revision({ base: "b0", head: "h1" }),
      mergedAt: null,
      closedAt: null,
    }

    const seen = yield* EffectQueue.unbounded<ReadonlyArray<QueuedPullRequest>>()

    yield* Effect.gen(function* () {
      const queue = yield* Queue
      const sql = yield* SqlClient.SqlClient

      yield* queue.watch().pipe(
        Stream.runForEach((rows) => EffectQueue.offer(seen, rows)),
        Effect.forkChild,
      )

      assert.deepStrictEqual(yield* EffectQueue.take(seen), [])

      const exit = yield* interruptedAt(queue.add([ref]), reached)

      assert.isTrue(Exit.hasInterrupts(exit))
      assert.deepStrictEqual(
        (yield* EffectQueue.take(seen)).map((queued) => queued.pullRequest.title),
        ["Greet"],
      )
      assert.deepStrictEqual(
        yield* sql<{ readonly node_id: string }>`SELECT node_id FROM queued_pull_request`,
        [{ node_id: "pr-1" }],
      )
    }).pipe(
      Effect.provide(
        Queue.layer.pipe(
          Layer.provide(SettingsStore.layer),
          Layer.provide(
            Layer.mock(GitHubClient)({
              queuedPullRequests: () => Effect.succeed([lookedUp]),
            }),
          ),
          Layer.provide(Layer.mock(Tours)({})),
          Layer.provide(Layer.mock(AgentReviews)({})),
          Layer.provideMerge(database),
          Layer.provideMerge(NodeFileSystem.layer),
          Layer.provide(serverConfig(home)),
        ),
      ),
    )
  }),
)

it.effect(
  "keeps a synced PR in the saved PR lists when interrupted after its event is stored",
  () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>()
      const database = yield* signaled(/INSERT OR IGNORE INTO event\b/, reached)
      const home = yield* temporaryDirectory
      const at = yield* updatedAt
      const followed = new FollowedRepository({ owner: "octo", repo: "glass" })
      const ref = new PullRequestRef({ owner: "octo", repo: "glass", number: 7 })

      yield* Effect.gen(function* () {
        const mirror = yield* PullRequestMirror
        const sql = yield* SqlClient.SqlClient
        const fs = yield* FileSystem.FileSystem

        yield* mirror.readInDetail((current) =>
          Effect.succeed(
            current.repositories.flatMap(({ pullRequests }) => pullRequests.map((pr) => pr.ref)),
          ),
        )

        const exit = yield* interruptedAt(
          mirror.sync("hubot", [followed], (current) =>
            current.repositories.flatMap(({ pullRequests }) => pullRequests),
          ),
          reached,
        )

        assert.isTrue(Exit.hasInterrupts(exit))

        const saved = yield* mirror.saved

        assert.equal(saved?.repositories[0]?.pullRequests[0]?.title, "Greet")
        assert.match(yield* fs.readFileString(join(home, "pull-requests.json")), /Greet/)
        assert.deepStrictEqual(yield* sql<{ readonly kind: string }>`SELECT kind FROM event`, [
          { kind: "ChecksFailed" },
        ])
      }).pipe(
        Effect.provide(
          PullRequestMirror.layer.pipe(
            Layer.provide(EventLog.layer),
            Layer.provide(
              Layer.mock(GitHubClient)({
                viewerTeams: Effect.succeed(new Set<string>()),
                repositoryPullRequests: () =>
                  Effect.succeed({
                    nextCursor: null,
                    candidates: [
                      {
                        id: "pr-7",
                        ref,
                        url: "https://github.com/octo/glass/pull/7",
                        title: "Greet",
                        author: "hubot",
                        isDraft: false,
                        isOpen: true,
                        updatedAt: at,
                        base: "b0",
                        head: "h1",
                        headBranch: "greet",
                        viewerIsAuthor: false,
                        viewerHasDrafts: false,
                        viewerHasSubmittedReview: false,
                        reviewRequests: { users: [], teams: [], nextCursor: null },
                      },
                    ],
                  }),
                pullRequestObservations: () =>
                  Effect.succeed(
                    new Map([
                      [
                        "pr-7",
                        { isOpen: true, base: "b0", head: "h1", checks: "failing" as const },
                      ],
                    ]),
                  ),
                pullRequestAttention: () => Effect.succeed(new Map()),
                subscribedPullRequests: () =>
                  Effect.succeed(
                    new Map([
                      [
                        "pr-7",
                        {
                          attention: {
                            changesRequested: false,
                            approved: false,
                            mergeClean: true,
                            awaitingReply: 0,
                            failingChecks: [new Check({ name: "ci", state: "failed", url: null })],
                          },
                          details: {
                            head: "h1",
                            base: "b0",
                            mergeConflict: false,
                            reviewThreads: [],
                            changesRequested: [],
                          },
                        },
                      ],
                    ]),
                  ),
              }),
            ),
            Layer.provideMerge(database),
            Layer.provideMerge(NodeFileSystem.layer),
            Layer.provide(serverConfig(home)),
          ),
        ),
      )
    }),
)
