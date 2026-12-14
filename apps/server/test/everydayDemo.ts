import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Cause, ConfigProvider, Duration, Effect, Latch, Layer, Redacted, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseLive, databaseFile } from "../src/Database"
import { EventLoopStalls } from "../src/eventLoopStalls"
import { GlassRpcs, TOKEN_PARAM, InputPending } from "@glass/contracts"
import { connectRpcClient } from "../src/rpcSocket"
import { signIn } from "./outsideAgent"
import { connectMcp } from "./mcpClient"
import { GlassMcpTools } from "../src/mcp/server"
import { Checkouts } from "../src/Checkouts"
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
  seedDemoLeads,
  seedDemoReview,
  scriptDocsChoices,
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
import { type followLauncher, DEMO_FAILED, DEMO_READY } from "./demoHome"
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

const providerOf = (environment: Record<string, string | undefined>) =>
  ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment))

const databaseOf = (provider: ReturnType<typeof providerOf>) =>
  DatabaseLive.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(ServerConfig.layer),
    Layer.provide(provider),
  )

// WARNING: The key covers every built server bundle, so any backend edit seeds the demo again: a narrower key would miss changes to migrations, seeding, the agent host or the fakes that the snapshot holds. Replays key on their recordings, since each replay stamps its own times.
const demoSnapshot = (scale: FakeScale, agentHost: string) => {
  const builds = new Set([import.meta.dirname, dirname(agentHost)])

  const modules = [...builds].flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".mjs"))
      .map((name) => join(dir, name)),
  )

  return demoSnapshotKey(
    [
      ...modules.toSorted((a, b) => basename(a).localeCompare(basename(b))),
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

  const { github, reviewed, showcase, environment, waitForReplies } = yield* startDemoServices(
    dirname(dataDirectory),
  )

  seedScaledPullRequests(github, scale.prs)
  seedWidePullRequest(github, scale.files)

  const demo = join(dataDirectory, "demo")
  const threadNames = demoThreadNames()
  const providers = yield* startDemoProviders(demo, showcase, waitForReplies, threadNames.branchFor)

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
  const { scale, reviewed, environment, showcase, threadNames } = yield* startFakes(dataDirectory)

  const [gitTime, checkout] = yield* Effect.timed(
    Effect.sync(() => demoCheckout(join(dataDirectory, "demo", "repositories"))),
  )

  Object.assign(process.env, environment)
  const configured = providerOf({ ...base, ...environment })
  const agentRunners = fakeAgentRunners(threadNames.branchFor, Effect.sleep("2 seconds"))

  const config = yield* ServerConfig.pipe(
    Effect.provide(ServerConfig.layer),
    Effect.provide(configured),
  )

  const database = databaseOf(configured)
  const nextId = countedIds()
  const replayed = process.env["GLASS_REPLAYED_TRANSCRIPTS"]

  yield* Effect.gen(function* () {
    if (replayed !== undefined) yield* seedReplayedThreads(replayed, checkout)

    yield* seedScaledThreads(scale, checkout)
  }).pipe(
    Effect.provide(Transcripts.layer.pipe(Layer.provideMerge(database))),
    Effect.provideService(NewId, nextId),
  )

  const { port } = config
  const token = Redacted.value(config.token)

  const reviewStarted = yield* Latch.make()

  const serverId = () => {
    const id = nextId()
    reviewStarted.openUnsafe()

    return id
  }

  const seedThreads = Effect.gen(function* () {
    // WARNING: Gallery needs stable Thread ids. Let the review claim the first id before history starts, then overlap its checkout with all remaining Turns.
    yield* reviewStarted.await

    const [creationTime, finishHistory] = yield* Effect.timed(
      startDemoHistory(port, token, checkout, threadNames.named, showcase),
    )

    const [[remainingTime, history], [leadTime]] = yield* Effect.all(
      [
        Effect.timed(finishHistory),
        Effect.timed(seedDemoLeads(port, token, threadNames, showcase)),
      ],
      { concurrency: "unbounded" },
    )

    return { history, creationTime, remainingTime, leadTime }
  })

  const [seeded, [reviewTime]] = yield* Effect.gen(function* () {
    yield* Layer.build(served(serve(agentRunners, GlassMcpTools, Checkouts.layer), configured))

    return yield* Effect.all(
      [
        seedThreads,
        Effect.timed(seedDemoReview(port, token, reviewed)),
        seedDemoToDos(port, token),
      ],
      { concurrency: "unbounded" },
    )
  }).pipe(Effect.provideService(NewId, serverId), Effect.scoped)

  const settled = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    yield* backdateDemoHistory(seeded.history)

    const working = yield* sql`SELECT 1 FROM thread_turn WHERE ended IS NULL LIMIT 1`

    return working.length === 0
  }).pipe(Effect.provide(database))

  const outcome = settled
    ? yield* Effect.timed(saveDemoSnapshot(snapshot, dataDirectory)).pipe(
        Effect.map(([time]) => `snapshot saved in ${ms(time)}`),
      )
    : "snapshot skipped because a Turn was still working"

  return `cold seed, Git checkout ${ms(gitTime)}, Agent review ${ms(reviewTime)} overlapping history creation ${ms(seeded.creationTime)}, then history completion ${ms(seeded.remainingTime)} alongside Leads ${ms(seeded.leadTime)}, ${outcome}`
})

const prepareDemo = Effect.gen(function* () {
  const base = {
    ...process.env,
    GLASS_PORT: String(yield* Effect.promise(freePort)),
    GLASS_TOKEN: randomUUID(),
  }

  const local = providerOf(base)

  const { dataDirectory, agentHostBundle } = yield* ServerConfig.pipe(
    Effect.provide(ServerConfig.layer),
    Effect.provide(local),
  )

  if (existsSync(databaseFile(dataDirectory)))
    return yield* Effect.die(new Error("Everyday setup requires a fresh Glass home"))

  const [lookupTime, snapshot] = yield* Effect.timed(
    Effect.map(fakeScale, (scale) => demoSnapshot(scale, agentHostBundle)),
  )

  const summary = hasDemoSnapshot(snapshot)
    ? yield* Effect.timed(restoreDemoSnapshot(snapshot, dataDirectory, databaseOf(local))).pipe(
        Effect.map(([time]) => `snapshot restored in ${ms(time)}`),
      )
    : yield* seedSettledDemo(snapshot, dataDirectory, base)

  return { dataDirectory, summary: `${summary}, snapshot key ${ms(lookupTime)}` }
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

const everydayDemo = Effect.fnUntraced(function* ({
  announce,
  incoming,
}: ReturnType<typeof followLauncher>) {
  const { dataDirectory, summary } = yield* Effect.scoped(prepareDemo)

  const [servicesTime, { scale, github, showcase, threadNames, holdGlobalChat, environment }] =
    yield* Effect.timed(startFakes(dataDirectory))

  scriptDocsChoices(showcase)
  const marker = (name: string) => join(dataDirectory, name)

  const prepared = Math.round(performance.now())
  announce(environment, { summary: `${summary}, services ${ms(servicesTime)}`, prepared })
  const message = yield* Effect.promise(() => incoming)
  const started = performance.now()
  const { url, token } = endpoint(message)
  const port = Number(new URL(url).port)
  const questions = seedOutsideQuestions(url + "?" + TOKEN_PARAM + "=" + token)

  const live = seedDemoThreads(port, token, threadNames.named, scale.busy, showcase, holdGlobalChat)

  // WARNING: Glass links a merged PR only when it was opened after its Thread, so these follow the demo Threads.
  const ready = settledPullRequests.map((pr) => ({
    title: pr.title,
    pr: seedReadyPullRequest(github, pr),
  }))

  const merging = mergeDemoPullRequests(port, token, ready)

  const elapsed = () => Math.round(performance.now() - started)
  const finished = Effect.sync(elapsed)
  // WARNING: Launchers wait for the demo-ready file, written once the demo Threads are seeded and these merged PRs' Threads are Settled, or the demo-failed file. They print its report, so it appears whole.
  yield* Effect.all(
    {
      questions: questions.pipe(Effect.andThen(finished)),
      live: live.pipe(Effect.map((first) => ({ first, inbox: elapsed() }))),
      merging: merging.pipe(Effect.andThen(finished)),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.scoped,
    Effect.map((times) => {
      const claude =
        times.live.first === undefined
          ? ""
          : `first Claude request ${Math.round(times.live.first - started)} ms, `

      const report = `Demo ready in ${elapsed()} ms from backend connection (outside questions ${times.questions} ms, ${claude}live Inbox ${times.live.inbox} ms, PR merges ${times.merging} ms)`
      const path = marker(DEMO_READY)
      writeFileSync(path + ".tmp", report)
      renameSync(path + ".tmp", path)
    }),
    Effect.catchCause((cause) =>
      Effect.logError("Couldn't seed the demo", cause).pipe(
        Effect.andThen(Effect.sync(() => writeFileSync(marker(DEMO_FAILED), Cause.pretty(cause)))),
      ),
    ),
  )

  return yield* Effect.never
})

export const runEveryday = (launcher: ReturnType<typeof followLauncher>) =>
  everydayDemo(launcher).pipe(
    Effect.provide(NodeSocket.layerWebSocketConstructor),
    Effect.provide(EventLoopStalls),
    Effect.scoped,
    runMain(wideEventsToStdoutAndOtlp("backend").pipe(Layer.provide(FetchHttpClient.layer))),
  )
