import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Cause, Config, ConfigProvider, Duration, Effect, Layer, Redacted, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseLive, databaseFile } from "../src/Database"
import { EventLoopStalls } from "../src/eventLoopStalls"
import { once } from "node:events"
import { GlassRpcs, TOKEN_PARAM, InputPending } from "@glass/contracts"
import { connectRpcClient } from "../src/rpcSocket"
import { signIn } from "./outsideAgent"
import { connectMcp } from "./mcpClient"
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
  backdateDemoHistory,
  demoThreadNames,
  mergeDemoPullRequests,
  startDemoHistory,
  seedDemoLeadsAndReview,
  seedDemoThreads,
  startDemoProviders,
} from "./demoThread"
import {
  DEMO_GATEWAY_REPOSITORY,
  DEMO_REPOSITORY,
  seedMergedPullRequest,
  scaledSettledPullRequest,
  seedReadyPullRequest,
  seedScaledPullRequests,
  seedWidePullRequest,
  settledPullRequests,
} from "./demoPullRequests"
import { startDemoServices } from "./demoServices"
import { fakeAgentRunners } from "./fakeAgentRunners"
import { followLauncher, dataOf, DEMO_FAILED, DEMO_PREPARED, DEMO_READY } from "./demoHome"
import { type FakeScale, fakeScale, seedScaledThreads } from "./demoScale"
import {
  demoSnapshotKey,
  hasDemoSnapshot,
  restoreDemoSnapshot,
  saveDemoSnapshot,
} from "./demoSnapshot"
import { seedDemoToDos } from "./demoToDos"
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

const countedIds = () => {
  let count = 0

  return () => `${(++count).toString(16).padStart(8, "0")}${COUNTED_ID_TAIL}`
}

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

const startFakes = Effect.fnUntraced(function* (dataDirectory: string) {
  const scale = yield* fakeScale
  const { github, reviewed, showcase, environment } = yield* startDemoServices
  seedScaledPullRequests(github, scale.prs)
  seedWidePullRequest(github, scale.files)

  const demo = join(dataDirectory, "demo")
  const threadNames = demoThreadNames()
  const providers = yield* startDemoProviders(demo, showcase, threadNames.branchFor)

  github.seedBranches(DEMO_REPOSITORY, { defaultBranch: "main", branches: ["main", "develop"] })

  github.pushRepository({ owner: DEMO_REPOSITORY.owner, repo: "skills" }, "main", {
    "team/architect/SKILL.md":
      "---\nname: architect\ndescription: Shape a design before writing code.\n---\n\nSketch the modules first.\n",
    "team/reviewer/SKILL.md":
      "---\nname: reviewer\ndescription: Review a change for bugs and gaps.\n---\n\nRead the diff twice.\n",
  })

  installFakeSandboxProvider(
    dirname(dataDirectory),
    {
      root: join(demo, "sandboxes"),
      cloneFrom: join(demo, "repositories", `${DEMO_REPOSITORY.repo}-origin.git`),
      piCommand: providers.commands.pi,
      claudeCommand: providers.commands["claude-code"],
    },
    // WARNING: Resolves next to dist-fake/fakeBackend.mjs, from the fakeSandboxProvider entry in vite.config.ts.
    fileURLToPath(new URL("fakeSandboxProvider.mjs", import.meta.url)),
  )

  seedDemoSettings(dataDirectory)

  for (let thread = 0; thread < scale.settled; thread++)
    seedMergedPullRequest(github, scaledSettledPullRequest(thread))

  writeAgentCommands(dataDirectory, providers.commands)

  return {
    environment: { ...environment, ...providers.environment },
    scale,
    github,
    reviewed,
    showcase,
    checkout: demoCheckout(join(demo, "repositories")),
    holdGlobalChat: providers.holdGlobalChat,
    threadNames,
  }
})

const served = <A, E, R>(server: Layer.Layer<A, E, R>, provider: ReturnType<typeof providerOf>) =>
  server.pipe(Layer.provide(ServerConfig.layer), Layer.provide(provider))

const ms = (time: Duration.Duration) => `${Math.round(Duration.toMillis(time))} ms`

const seedSettledDemo = Effect.fnUntraced(function* (
  snapshot: string,
  dataDirectory: string,
  base: Record<string, string | undefined>,
) {
  const { scale, reviewed, environment, showcase, checkout, threadNames } =
    yield* startFakes(dataDirectory)

  Object.assign(process.env, environment)
  const configured = providerOf({ ...base, ...environment })
  const agentRunners = fakeAgentRunners(threadNames.branchFor, Effect.sleep("2 seconds"))

  const config = yield* ServerConfig.pipe(
    Effect.provide(ServerConfig.layer),
    Effect.provide(configured),
  )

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

    // WARNING: Gallery depends on Thread creation order. Leads can start once history has its ids, even while those Turns finish.
    const [creationTime, finishHistory] = yield* Effect.timed(
      startDemoHistory(port, token, checkout, threadNames.named, showcase),
    )

    const [[remainingTime, history], [leadTime]] = yield* Effect.all(
      [
        Effect.timed(finishHistory),
        Effect.timed(
          seedDemoLeadsAndReview(port, token, checkout, reviewed, threadNames, showcase),
        ),
        seedDemoToDos(port, token),
      ],
      { concurrency: "unbounded" },
    )

    return { history, creationTime, remainingTime, leadTime }
  }).pipe(Effect.scoped)

  const settled = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    yield* backdateDemoHistory(seeded.history)

    const working = yield* sql`SELECT 1 FROM thread_turn WHERE ended IS NULL LIMIT 1`

    return working.length === 0
  }).pipe(Effect.provide(database))

  if (settled) saveDemoSnapshot(snapshot, dataDirectory)
  else yield* Effect.logWarning("A demo Turn was still working, so no demo snapshot was saved")

  const outcome = settled ? "snapshot saved" : "snapshot skipped because a Turn was still working"

  return `cold seed, history creation ${ms(seeded.creationTime)}, then history completion ${ms(seeded.remainingTime)} alongside Leads and Agent review ${ms(seeded.leadTime)}, ${outcome}`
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
    : yield* seedSettledDemo(snapshot, dataDirectory, base)

  writeFileSync(join(dataDirectory, DEMO_PREPARED), summary)
})

const endpoint = Schema.decodeUnknownSync(
  Schema.Struct({ url: Schema.String, token: Schema.String }),
)

const seedOutsideQuestions = Effect.fnUntraced(function* (address: string) {
  const client = yield* connectRpcClient(GlassRpcs, address)

  const ask = Effect.fnUntraced(function* (name: string, title: string, choices: string[]) {
    const { origin, token } = yield* signIn(client, name)
    const mcp = yield* connectMcp(origin, token, name)

    const result = yield* mcp.call("request_input", {
      type: "question",
      blocking: false,
      title,
      choices,
    })

    Schema.decodeUnknownSync(InputPending)(result.structuredContent)
  })

  yield* ask("Claude Code", "Ship the retry change?", ["Ship it", "Hold it"])
  yield* ask("Codex", "Which branch should the gateway timeout fix go to?", [
    "main",
    "release/1.5",
    "Both",
  ])
})

const runDemo = Effect.gen(function* () {
  followLauncher()

  const dataDirectory = dataOf(yield* Config.String("GLASS_HOME"))

  const { scale, github, showcase, checkout, threadNames, holdGlobalChat, environment } =
    yield* startFakes(dataDirectory)

  const marker = (name: string) => join(dataDirectory, name)

  if (!existsSync(marker(DEMO_PREPARED)))
    return yield* Effect.die(new Error("Prepare a fresh demo before starting services"))
  rmSync(marker(DEMO_PREPARED))
  const incoming = once(process, "message")
  process.send!(environment)
  const [message] = yield* Effect.promise(() => incoming)
  const { url, token } = endpoint(message)
  const port = Number(new URL(url).port)
  const questions = seedOutsideQuestions(url + "?" + TOKEN_PARAM + "=" + token)

  const live = seedDemoThreads(
    port,
    token,
    checkout,
    threadNames.named,
    scale.busy,
    showcase,
    holdGlobalChat,
  )

  // WARNING: Glass links a merged PR only when it was opened after its Thread, so these follow the demo Threads.
  const ready = settledPullRequests.map((pr) => ({
    title: pr.title,
    pr: seedReadyPullRequest(github, pr),
  }))

  const merging = mergeDemoPullRequests(port, token, ready)

  // WARNING: Launchers wait for the demo-ready file, written once the demo Threads are seeded and these merged PRs' Threads are Settled, or the demo-failed file.
  yield* Effect.all([questions, live, merging], { concurrency: "unbounded", discard: true }).pipe(
    Effect.andThen(Effect.sync(() => writeFileSync(marker(DEMO_READY), ""))),
    Effect.catchCause((cause) =>
      Effect.logError("Couldn't seed the demo", cause).pipe(
        Effect.andThen(Effect.sync(() => writeFileSync(marker(DEMO_FAILED), Cause.pretty(cause)))),
      ),
    ),
  )

  return yield* Effect.never
})

const main = prepare ? prepareDemo.pipe(Effect.provideService(NewId, countedIds())) : runDemo

main.pipe(
  Effect.provide(NodeSocket.layerWebSocketConstructor),
  Effect.provide(EventLoopStalls),
  Effect.scoped,
  runMain(wideEventsToStdoutAndOtlp("backend").pipe(Layer.provide(FetchHttpClient.layer))),
)
