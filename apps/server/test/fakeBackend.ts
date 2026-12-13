import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Cause, ConfigProvider, Context, Duration, Effect, Layer, Redacted } from "effect"
import { FetchHttpClient } from "effect/http"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseLive, databaseFile } from "../src/Database"
import { EventLoopStalls } from "../src/eventLoopStalls"
import { ASK_TIMEOUT_SECONDS, AgentInputs } from "../src/AgentInputs"
import { GlassMcpTools } from "../src/mcp/server"
import { NewId } from "../src/NewId"
import { serve } from "../src/server"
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
import { DEMO_FAILED, DEMO_PREPARED, DEMO_READY } from "./demoHome"
import { type FakeScale, fakeScale, seedScaledThreads } from "./demoScale"
import {
  demoSnapshotKey,
  hasDemoSnapshot,
  restoreDemoSnapshot,
  saveDemoSnapshot,
} from "./demoSnapshot"
import { seedDemoToDos } from "./demoToDos"
import { seedTourOverviewPullRequests } from "./demoTourOverviews"
import { FAKE_PI_MODEL } from "./fakeModelProvider"
import { installFakeSandboxProvider } from "./fakeSandboxProvider"
import { freePort } from "./ports"
import { seedReplayedThreads } from "./replayedThreads"

const seedDemoSettings = (dataDirectory: string) => {
  const settings = join(dataDirectory, "settings.json")

  if (existsSync(settings)) return

  mkdirSync(dirname(settings), { recursive: true })
  writeFileSync(
    settings,
    JSON.stringify({
      followedRepositories: [DEMO_REPOSITORY, DEMO_GATEWAY_REPOSITORY],
      agentReviewEngine: { harness: "pi", model: FAKE_PI_MODEL, effort: null },
    }),
  )
}

const COUNTED_ID_TAIL = "-0000-4000-8000-000000000000"

const countedIds = (after: number) => {
  let count = after

  return () => `${(++count).toString(16).padStart(8, "0")}${COUNTED_ID_TAIL}`
}

const lastCountedId = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const [last] = yield* sql<{ readonly id: string }>`
    SELECT id FROM thread WHERE id LIKE ${`%${COUNTED_ID_TAIL}`} ORDER BY id DESC LIMIT 1
  `

  return last === undefined ? 0 : Number.parseInt(last.id.slice(0, 8), 16)
})

const prepare = process.argv.includes("--prepare")

const providerOf = (environment: Record<string, string | undefined>) =>
  ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment))

const databaseOf = (provider: ReturnType<typeof providerOf>) =>
  DatabaseLive.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(ServerConfig.layer),
    Layer.provide(provider),
  )

// WARNING: The key covers every built server bundle, so any backend edit seeds the demo again: a narrower key would miss changes to migrations, seeding, the agent host or the fakes that the snapshot holds. Replays key on their recordings, since each replay stamps its own times.
const demoSnapshot = (scale: FakeScale) => {
  const built = dirname(fileURLToPath(import.meta.url))

  return demoSnapshotKey(
    [
      ...readdirSync(built)
        .filter((file) => file.endsWith(".mjs"))
        .map((file) => join(built, file)),
      bundledPi,
      ...(process.env["GLASS_REPLAYED_TRANSCRIPTS"] === undefined
        ? []
        : [fileURLToPath(new URL("../test/recordings/", import.meta.url))]),
    ],
    scale,
  )
}

const startFakes = Effect.fnUntraced(function* (base: Record<string, string | undefined>) {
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
    ...base,
    GH_TOKEN: VIEWER.token,
    GLASS_GITHUB_API_URL: github.url,
    GLASS_GIT_REMOTE: github.gitUrl,
  }

  const configured = providerOf(environment)

  const config = yield* ServerConfig.pipe(
    Effect.provide(ServerConfig.layer),
    Effect.provide(configured),
  )

  const demo = join(config.dataDirectory, "demo")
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

  for (let thread = 0; thread < scale.settled; thread++)
    seedMergedPullRequest(github, scaledSettledPullRequest(thread))

  writeAgentCommands(config.dataDirectory, { "claude-code": claudeCommand, pi: bundledPi })

  const threadNames = demoThreadNames()

  return {
    scale,
    github,
    reviewed,
    environment,
    configured,
    config,
    showcase,
    checkout: demoCheckout(join(demo, "repositories")),
    threadNames,
    agentRunners: fakeAgentRunners(threadNames.branchFor, Effect.sleep("2 seconds")),
  }
})

const served = <A, E, R>(server: Layer.Layer<A, E, R>, provider: ReturnType<typeof providerOf>) =>
  server.pipe(Layer.provide(ServerConfig.layer), Layer.provide(provider))

const ms = (time: Duration.Duration) => `${Math.round(Duration.toMillis(time))} ms`

const seedSettledDemo = Effect.fnUntraced(function* (
  snapshot: string,
  base: Record<string, string | undefined>,
) {
  const { scale, configured, config, showcase, checkout, threadNames, agentRunners } =
    yield* startFakes(base)

  const database = databaseOf(configured)
  const replayed = process.env["GLASS_REPLAYED_TRANSCRIPTS"]

  yield* Effect.gen(function* () {
    if (replayed !== undefined) yield* seedReplayedThreads(replayed, checkout)

    yield* seedScaledThreads(scale, checkout)
  }).pipe(Effect.provide(Transcripts.layer.pipe(Layer.provideMerge(database))))

  const { port } = config
  const token = Redacted.value(config.token)

  const seeded = yield* Effect.gen(function* () {
    yield* Layer.build(served(serve(agentRunners, GlassMcpTools), configured))

    // WARNING: The fake backend numbers Thread ids in the order they're created, so history and Leads seed one after the other for the gallery to see the same ids every seed.
    const [historyTime, history] = yield* Effect.timed(
      seedDemoHistory(port, token, checkout, threadNames.named, showcase),
    )

    const [leadTime] = yield* Effect.timed(
      seedDemoLeads(port, token, checkout, threadNames, showcase),
    )

    return { history, historyTime, leadTime }
  }).pipe(Effect.scoped)

  const settled = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    yield* backdateDemoHistory(seeded.history)

    const working = yield* sql`SELECT 1 FROM thread_turn WHERE ended IS NULL LIMIT 1`

    return working.length === 0
  }).pipe(Effect.provide(database))

  if (settled) saveDemoSnapshot(snapshot, config.dataDirectory)
  else yield* Effect.logWarning("A demo Turn was still working, so no demo snapshot was saved")

  const outcome = settled ? "snapshot saved" : "snapshot skipped because a Turn was still working"

  return `cold seed, history ${ms(seeded.historyTime)}, Leads ${ms(seeded.leadTime)}, ${outcome}`
})

const prepareDemo = Effect.gen(function* () {
  const base = {
    ...process.env,
    GLASS_PORT: String(yield* Effect.promise(freePort)),
    GLASS_TOKEN: randomUUID(),
  }

  const local = providerOf(base)

  const { dataDirectory } = yield* ServerConfig.pipe(
    Effect.provide(ServerConfig.layer),
    Effect.provide(local),
  )

  if (existsSync(databaseFile(dataDirectory))) return

  const snapshot = demoSnapshot(yield* fakeScale)

  const summary = hasDemoSnapshot(snapshot)
    ? yield* restoreDemoSnapshot(snapshot, dataDirectory, databaseOf(local)).pipe(
        Effect.as("snapshot restored"),
      )
    : yield* seedSettledDemo(snapshot, base)

  writeFileSync(join(dataDirectory, DEMO_PREPARED), summary)
})

const runDemo = Effect.gen(function* () {
  const {
    scale,
    github,
    reviewed,
    configured,
    config,
    showcase,
    checkout,
    threadNames,
    agentRunners,
  } = yield* startFakes(process.env)

  const marker = (name: string) => join(config.dataDirectory, name)

  if (!existsSync(databaseFile(config.dataDirectory)))
    return yield* Effect.die(
      new Error("No demo to run: start fakeBackend.mjs with --prepare first"),
    )

  const prepared = existsSync(marker(DEMO_PREPARED))

  for (const name of [DEMO_PREPARED, DEMO_READY, DEMO_FAILED]) rmSync(marker(name), { force: true })

  const ids = countedIds(yield* lastCountedId.pipe(Effect.provide(databaseOf(configured))))

  const running = yield* Layer.build(served(serve(agentRunners, GlassMcpTools), configured)).pipe(
    Effect.provideService(NewId, ids),
  )

  const questions = Context.get(running, AgentInputs)

  yield* questions
    .ask({
      type: "question",
      message: null,
      attachments: [],
      asyncOwner: "demo",
      title: "Ship the retry change?",
      choices: ["Ship it", "Hold it"],
      session: "demo-session",
      askedBy: "Claude Code",
      timeout: Duration.seconds(ASK_TIMEOUT_SECONDS),
    })
    .pipe(Effect.forkScoped)

  yield* questions
    .ask({
      type: "question",
      message: null,
      attachments: [],
      asyncOwner: "demo",
      title: "Which branch should the gateway timeout fix go to?",
      choices: ["main", "release/1.5", "Both"],
      session: "demo-session-2",
      askedBy: "Codex",
      timeout: Duration.seconds(ASK_TIMEOUT_SECONDS),
    })
    .pipe(Effect.forkScoped)

  const live = prepared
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
    Effect.andThen(Effect.sync(() => writeFileSync(marker(DEMO_READY), ""))),
    Effect.catchCause((cause) =>
      Effect.logError("Couldn't seed the demo", cause).pipe(
        Effect.andThen(Effect.sync(() => writeFileSync(marker(DEMO_FAILED), Cause.pretty(cause)))),
      ),
    ),
  )

  return yield* Effect.never
})

const main = prepare ? prepareDemo.pipe(Effect.provideService(NewId, countedIds(0))) : runDemo

main.pipe(
  Effect.provide(NodeSocket.layerWebSocketConstructor),
  Effect.provide(EventLoopStalls),
  Effect.scoped,
  runMain(wideEventsToStdoutAndOtlp("backend").pipe(Layer.provide(FetchHttpClient.layer))),
)
