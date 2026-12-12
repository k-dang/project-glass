import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Cause, ConfigProvider, Context, Duration, Effect, Layer, Redacted } from "effect"
import { FetchHttpClient } from "effect/http"
import { SqlClient } from "effect/sql"
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseLive } from "../src/Database"
import { EventLoopStalls } from "../src/eventLoopStalls"
import { ASK_TIMEOUT_SECONDS, OutsideQuestions } from "../src/OutsideQuestions"
import { GlassMcpTools } from "../src/mcp/server"
import { listen, serve } from "../src/server"
import { ServerConfig } from "../src/ServerConfig"
import { Transcripts } from "../src/Transcripts"
import { runMain, wideEventsToStdoutAndOtlp } from "../src/wideEvents"
import { writeAgentCommands } from "./agentCommands"
import {
  bundledPi,
  demoCheckout,
  demoShowcase,
  backdateDemoHistory,
  demoThreadNames,
  mergeDemoPullRequests,
  seedDemoHistory,
  seedDemoLeads,
  seedDemoThreads,
  startDemoClaude,
  startDemoPi,
} from "./demoThread"
import {
  DEMO_GATEWAY_REPOSITORY,
  DEMO_REPOSITORY,
  seedDemoPullRequests,
  seedMergedPullRequest,
  scaledSettledPullRequest,
  seedReadyPullRequest,
  seedScaledPullRequests,
  seedWidePullRequest,
  settledPullRequests,
} from "./demoPullRequests"
import { mergeAsks } from "./demoReports"
import { startDemoSite } from "./demoSite"
import { startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"
import { fakeAgentRunners } from "./fakeAgentRunners"
import { DEMO_FAILED, DEMO_READY } from "./glassHome"
import { fakeScale, seedScaledThreads } from "./demoScale"
import {
  demoSnapshotKey,
  hasDemoSnapshot,
  relocateDemoDatabase,
  restoreDemoSnapshot,
  saveDemoSnapshot,
} from "./demoSnapshot"
import { seedDemoToDos } from "./demoToDos"
import { seedTourOverviewPullRequests } from "./demoTourOverviews"
import { FAKE_PI_MODEL } from "./fakeModelProvider"
import { installFakeSandboxProvider } from "./fakeSandboxProvider"
import { portOf } from "./ports"
import { seedReplayedThreads } from "./replayedThreads"

const freePort = Effect.promise(
  () =>
    new Promise<number>((resolve) => {
      const server = createServer()
      server.listen(0, "127.0.0.1", () => {
        const port = portOf(server)
        server.close(() => resolve(port))
      })
    }),
)

const seedDemoSettings = (dataDirectory: string) => {
  const settings = join(dataDirectory, "settings.json")

  if (existsSync(settings)) return

  mkdirSync(dirname(settings), { recursive: true })
  writeFileSync(
    settings,
    JSON.stringify({
      followedRepositories: [DEMO_REPOSITORY, DEMO_GATEWAY_REPOSITORY],
      agentReviewModels: { pi: FAKE_PI_MODEL },
    }),
  )
}

const prepare = process.argv.includes("--prepare")

const main = Effect.gen(function* () {
  const scale = yield* fakeScale
  const github = yield* startFakeGitHub({ git: true })
  const { reviewed, readmeFix, health } = seedDemoPullRequests(github)
  seedTourOverviewPullRequests(github)
  seedScaledPullRequests(github, scale.prs)
  seedWidePullRequest(github, scale.files)

  const claudeDirectory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "glass-fake-claude-"))),
    (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
  )

  const claudeCommand = yield* startDemoClaude(claudeDirectory)

  const environment = {
    ...process.env,
    GH_TOKEN: VIEWER.token,
    GLASS_GITHUB_API_URL: github.url,
    GLASS_GIT_REMOTE: github.gitUrl,
  }

  const configured = ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment))

  const config = yield* ServerConfig.pipe(
    Effect.provide(ServerConfig.layer),
    Effect.provide(configured),
  )

  const demo = join(config.dataDirectory, "demo")
  const prepared = join(config.dataDirectory, "demo-prepared")
  const replayed = process.env["GLASS_REPLAYED_TRANSCRIPTS"]
  const built = dirname(fileURLToPath(import.meta.url))

  // WARNING: The key covers every built server bundle, so any backend edit seeds the demo again: a narrower key would miss changes to migrations, seeding, the agent host or the fakes that the snapshot holds.
  const snapshot = demoSnapshotKey(
    [
      ...readdirSync(built)
        .filter((file) => file.endsWith(".mjs"))
        .map((file) => join(built, file)),
      bundledPi,
      ...(replayed === undefined ? [] : [replayed]),
    ],
    { scale: process.env["GLASS_FAKE_SCALE"] },
  )

  const moved =
    !existsSync(join(config.dataDirectory, "glass.db")) && hasDemoSnapshot(snapshot)
      ? restoreDemoSnapshot(snapshot, config.dataDirectory)
      : undefined

  const showcase = demoShowcase(yield* startDemoSite, mergeAsks(readmeFix, health))
  yield* startDemoPi(join(demo, "pi"), showcase)

  github.seedBranches(DEMO_REPOSITORY, { defaultBranch: "main", branches: ["main", "develop"] })

  github.pushRepository({ owner: DEMO_REPOSITORY.owner, repo: "skills" }, "main", {
    "team/architect/SKILL.md":
      "---\nname: architect\ndescription: Shape a design before writing code.\n---\n\nSketch the modules first.\n",
    "team/reviewer/SKILL.md":
      "---\nname: reviewer\ndescription: Review a change for bugs and gaps.\n---\n\nRead the diff twice.\n",
  })

  installFakeSandboxProvider(
    dirname(config.dataDirectory),
    {
      root: join(demo, "sandboxes"),
      cloneFrom: join(demo, "repositories", `${DEMO_REPOSITORY.repo}-origin.git`),
      piCommand: bundledPi,
      claudeCommand,
    },
    // WARNING: Resolves next to dist-fake/fakeBackend.mjs, from the fakeSandboxProvider entry in vite.config.ts.
    fileURLToPath(new URL("fakeSandboxProvider.mjs", import.meta.url)),
  )

  seedDemoSettings(config.dataDirectory)

  const checkout = demoCheckout(join(demo, "repositories"))

  const seeding = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    if (moved !== undefined) {
      yield* relocateDemoDatabase(moved)

      return "live"
    }

    const existing = yield* sql`SELECT 1 FROM thread LIMIT 1`

    if (existing.length > 0) return existsSync(prepared) ? "live" : "none"

    if (replayed !== undefined) yield* seedReplayedThreads(replayed, checkout)

    yield* seedScaledThreads(scale, checkout)

    return "all"
  }).pipe(
    Effect.provide(
      Transcripts.layer.pipe(
        Layer.provideMerge(DatabaseLive),
        Layer.provide(NodeServices.layer),
        Layer.provide(ServerConfig.layer),
        Layer.provide(configured),
      ),
    ),
  )

  for (let thread = 0; thread < scale.settled; thread++)
    seedMergedPullRequest(github, scaledSettledPullRequest(thread))

  writeAgentCommands(config.dataDirectory, { claudeCommand, piCommand: bundledPi })

  const threadNames = demoThreadNames()

  const served = <A, E, R>(server: Layer.Layer<A, E, R>, provider: typeof configured) =>
    server.pipe(Layer.provide(ServerConfig.layer), Layer.provide(provider))

  const agentRunners = fakeAgentRunners(threadNames.branchFor)

  const database = DatabaseLive.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(ServerConfig.layer),
    Layer.provide(configured),
  )

  // WARNING: The desktop gives the backend 20 seconds to report ready, longer than seeding the settled demo takes, so launchers run this with --prepare first, which restores the snapshot or seeds and saves one on a backend that reports nothing.
  if (seeding === "all")
    yield* Effect.gen(function* () {
      const port = yield* freePort
      const token = Redacted.value(config.token)

      const [history] = yield* Layer.build(
        served(
          listen(agentRunners, GlassMcpTools),
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({ ...environment, GLASS_PORT: String(port) }),
          ),
        ),
      ).pipe(
        Effect.andThen(
          Effect.all(
            [
              seedDemoHistory(port, token, checkout, threadNames.named, showcase),
              seedDemoLeads(port, token, checkout, threadNames, showcase),
            ],
            { concurrency: "unbounded" },
          ),
        ),
        Effect.scoped,
      )

      const settled = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient

        yield* backdateDemoHistory(history)

        const working = yield* sql`SELECT 1 FROM thread_turn WHERE ended IS NULL LIMIT 1`

        return working.length === 0
      }).pipe(Effect.provide(database))

      if (settled) saveDemoSnapshot(snapshot, config.dataDirectory)
      else yield* Effect.logWarning("A demo Turn was still working, so no demo snapshot was saved")
    })

  if (prepare) {
    if (seeding !== "none") writeFileSync(prepared, "")

    return yield* Effect.void
  }

  for (const marker of [
    prepared,
    join(config.dataDirectory, DEMO_READY),
    join(config.dataDirectory, DEMO_FAILED),
  ])
    rmSync(marker, { force: true })

  const running = yield* Layer.build(served(serve(agentRunners, GlassMcpTools), configured))

  const questions = Context.get(running, OutsideQuestions)

  yield* questions
    .ask({
      question: "Ship the retry change?",
      choices: ["Ship it", "Hold it"],
      session: "demo-session",
      askedBy: "Claude Code",
      timeout: Duration.seconds(ASK_TIMEOUT_SECONDS),
    })
    .pipe(Effect.forkScoped)

  yield* questions
    .ask({
      question: "Which branch should the gateway timeout fix go to?",
      choices: ["main", "release/1.5", "Both"],
      session: "demo-session-2",
      askedBy: "Codex",
      timeout: Duration.seconds(ASK_TIMEOUT_SECONDS),
    })
    .pipe(Effect.forkScoped)

  const live =
    seeding !== "none"
      ? seedDemoThreads(
          config.port,
          Redacted.value(config.token),
          checkout,
          reviewed,
          threadNames.named,
          scale.busy,
          showcase,
        )
      : Effect.void

  // WARNING: Glass links a merged PR only when it was opened after its Thread, so these follow the demo Threads.
  const ready = settledPullRequests.map((pr) => ({
    title: pr.title,
    pr: seedReadyPullRequest(github, pr),
  }))

  const merging = mergeDemoPullRequests(config.port, Redacted.value(config.token), ready)

  // WARNING: Launchers wait for the demo-ready file, written once the demo Threads are seeded and these merged PRs' Threads are Settled, or the demo-failed file.
  yield* seedDemoToDos(config.port, Redacted.value(config.token)).pipe(
    Effect.andThen(Effect.all([live, merging], { concurrency: "unbounded", discard: true })),
    Effect.andThen(Effect.sync(() => writeFileSync(join(config.dataDirectory, DEMO_READY), ""))),
    Effect.catchCause((cause) =>
      Effect.logError("Couldn't seed the demo", cause).pipe(
        Effect.andThen(
          Effect.sync(() =>
            writeFileSync(join(config.dataDirectory, DEMO_FAILED), Cause.pretty(cause)),
          ),
        ),
      ),
    ),
  )

  return yield* Effect.never
})

main.pipe(
  Effect.provide(NodeSocket.layerWebSocketConstructor),
  Effect.provide(EventLoopStalls),
  Effect.scoped,
  runMain(wideEventsToStdoutAndOtlp("backend").pipe(Layer.provide(FetchHttpClient.layer))),
)
