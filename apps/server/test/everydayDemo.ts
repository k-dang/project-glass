import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Cause, Console, ConfigProvider, Duration, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DEMO_INPUTS } from "../../../scripts/demoInputs"
import { ActivityLog } from "../src/ActivityLog"
import { DatabaseLive, databaseFile } from "../src/Database"
import { EventLoopStalls } from "../src/eventLoopStalls"
import { GlassRpcs, TOKEN_PARAM, InputPending } from "@glass/contracts"
import { connectRpcClient } from "../src/rpcSocket"
import { signIn } from "./outsideAgent"
import { connectMcp, decodeStructured } from "./mcpClient"
import { EventLog } from "../src/EventLog"
import { GitHubAuth } from "../src/github/GitHubAuth"
import { GitHubClient } from "../src/github/GitHubClient"
import { GlassDocs } from "../src/GlassDocs"
import { LeadNotes } from "../src/LeadNotes"
import { NewId } from "../src/NewId"
import { ServerConfig } from "../src/ServerConfig"
import { SettingsStore } from "../src/SettingsStore"
import { Subscriptions } from "../src/Subscriptions"
import { ToDos } from "../src/ToDos"
import { Transcripts } from "../src/Transcripts"
import { runMain } from "../src/wideEvents"
import { writeAgentCommands } from "./agentCommands"
import {
  demoCheckout,
  demoThreadNames,
  mergeDemoPullRequests,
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
import { seedDemoHistory } from "./demoHistory"
import { startDemoServices } from "./demoServices"
import { decodeEndpoint } from "./demoEndpoint"
import { DEMO_WAIT_MINUTES, type followLauncher, markDemoFailed, markDemoSeeded } from "./demoHome"
import { type FakeScale, fakeScale, noScale, seedScaledThreads } from "./demoScale"
import {
  demoSnapshotKey,
  hasDemoSnapshot,
  restoreDemoSnapshot,
  saveDemoSnapshot,
} from "./demoSnapshot"
import { FAKE_PI_MODEL } from "./fakeModelProvider"
import { installFakeSandboxProvider } from "./fakeSandboxProvider"
import { VIEWER } from "./fakePullRequest"
import { fakeAuth } from "./gitHubClient"
import { freePort } from "./ports"
import { seedReplayedThreads } from "./replayedThreads"
import { galleryReplay } from "./galleryReplay"
import { UntilLimitMs } from "./until"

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

const idOf = (subject: string) => {
  const digest = createHash("sha256").update(subject).digest("hex")

  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

const providerOf = (environment: Record<string, string | undefined>) =>
  ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment))

const databaseOf = (provider: ReturnType<typeof providerOf>) =>
  DatabaseLive.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(ServerConfig.layer),
    Layer.provide(provider),
  )

const demoSnapshot = () => {
  const inputs = [join(import.meta.dirname, DEMO_INPUTS)]

  if (galleryReplay) inputs.push(galleryReplay.recordings)

  return demoSnapshotKey(inputs)
}

const startFakes = Effect.fnUntraced(function* (dataDirectory: string, scale: FakeScale) {
  const { github, reviewed, showcase, environment, waitForReplies } = yield* startDemoServices(
    dirname(dataDirectory),
  )

  seedScaledPullRequests(github, scale.prs)
  seedWidePullRequest(github, scale.files)

  const demo = join(dataDirectory, "demo")
  const threadNames = demoThreadNames()
  const providers = yield* startDemoProviders(demo, showcase, waitForReplies, threadNames.nameFor)

  github.seedBranches(DEMO_REPOSITORY, { defaultBranch: "main", branches: ["main", "develop"] })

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
    github,
    reviewed,
    showcase,
    holdGlobalChat: providers.holdGlobalChat,
    threadNames,
  }
})

const seedServices = (provider: ReturnType<typeof providerOf>) =>
  Layer.mergeAll(Subscriptions.layer, ToDos.layer, LeadNotes.layer, GlassDocs.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(Transcripts.layer, EventLog.layer, ActivityLog.layer)),
    Layer.provideMerge(GitHubClient.layer),
    Layer.provideMerge(SettingsStore.layer),
    Layer.provide(Layer.succeed(GitHubAuth, fakeAuth(VIEWER.token))),
    Layer.provideMerge(databaseOf(provider)),
    Layer.provideMerge(ServerConfig.layer),
    Layer.provide(NodeServices.layer),
    Layer.provide(provider),
  )

const ms = (time: Duration.Duration) => `${Math.round(Duration.toMillis(time))} ms`

const seedSettledDemo = Effect.fnUntraced(function* (
  snapshot: string,
  dataDirectory: string,
  base: Record<string, string | undefined>,
) {
  const { reviewed, environment, showcase } = yield* startFakes(dataDirectory, noScale)

  const [gitTime, checkout] = yield* Effect.timed(
    Effect.sync(() => demoCheckout(join(dataDirectory, "demo", "repositories"))),
  )

  const services = seedServices(providerOf({ ...base, ...environment }))

  if (galleryReplay)
    yield* seedReplayedThreads(galleryReplay.transcripts, checkout).pipe(
      Effect.provide(services),
      Effect.provideService(NewId, idOf),
    )

  const [historyTime] = yield* seedDemoHistory({
    checkout,
    piSessions: join(environment.PI_CODING_AGENT_DIR, "sessions"),
    reviewed,
    showcase,
  }).pipe(Effect.provide(services), Effect.provideService(NewId, idOf), Effect.timed)

  const [saveTime] = yield* Effect.timed(saveDemoSnapshot(snapshot, dataDirectory))

  return `cold seed, Git checkout ${ms(gitTime)}, history ${ms(historyTime)}, snapshot saved in ${ms(saveTime)}`
})

const prepareDemo = Effect.fnUntraced(function* (scale: FakeScale) {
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

  if (existsSync(databaseFile(dataDirectory)))
    return yield* Effect.die(new Error("Everyday setup requires a fresh Glass home"))

  const [lookupTime, snapshot] = yield* Effect.timed(Effect.sync(demoSnapshot))

  const fresh = process.env["GLASS_DEMO_FRESH"] === "1"

  const summary =
    !fresh && hasDemoSnapshot(snapshot)
      ? yield* Effect.timed(restoreDemoSnapshot(snapshot, dataDirectory, databaseOf(local))).pipe(
          Effect.map(([time]) => `snapshot restored in ${ms(time)}`),
        )
      : yield* seedSettledDemo(snapshot, dataDirectory, base)

  const [scaleTime] = yield* seedScaledThreads(
    scale,
    join(dataDirectory, "demo", "repositories", DEMO_REPOSITORY.repo),
  ).pipe(
    Effect.provide(Transcripts.layer.pipe(Layer.provideMerge(databaseOf(local)))),
    Effect.provideService(NewId, idOf),
    Effect.timed,
  )

  return {
    dataDirectory,
    summary: `${summary}, scaled Threads ${ms(scaleTime)}, snapshot key ${ms(lookupTime)}`,
  }
})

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

    decodeStructured(InputPending)(result)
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
  const scale = yield* fakeScale
  const { dataDirectory, summary } = yield* Effect.scoped(prepareDemo(scale))

  const [servicesTime, { github, showcase, threadNames, holdGlobalChat, environment }] =
    yield* Effect.timed(startFakes(dataDirectory, scale))

  scriptDocsChoices(showcase)

  const prepared = Math.round(performance.now())
  announce(environment, { summary: `${summary}, services ${ms(servicesTime)}`, prepared })

  const seed = Effect.gen(function* () {
    const message = yield* Effect.promise(() => incoming)
    const started = performance.now()
    const { url, token } = decodeEndpoint(message)
    const port = Number(new URL(url).port)
    const questions = seedOutsideQuestions(url + "?" + TOKEN_PARAM + "=" + token)

    const live = seedDemoThreads(
      port,
      token,
      threadNames.named,
      scale.busy,
      showcase,
      holdGlobalChat,
    )

    const ready = settledPullRequests.map((pr) => ({
      title: pr.title,
      pr: seedReadyPullRequest(github, pr),
    }))

    const merging = mergeDemoPullRequests(port, token, ready)

    const elapsed = () => Math.round(performance.now() - started)
    const finished = Effect.sync(elapsed)

    const times = yield* Effect.all(
      {
        questions: questions.pipe(Effect.andThen(finished)),
        live: live.pipe(Effect.map((first) => ({ first, asking: elapsed() }))),
        settled: merging.pipe(Effect.andThen(finished)),
      },
      { concurrency: "unbounded" },
    )

    const claude =
      times.live.first === undefined
        ? ""
        : `first Claude request ${Math.round(times.live.first - started)} ms, `

    return `Demo ready in ${elapsed()} ms from backend connection (outside questions ${times.questions} ms, ${claude}live requests ${times.live.asking} ms, PR merges ${times.settled} ms)`
  })

  yield* seed.pipe(
    Effect.scoped,
    Effect.map((report) => markDemoSeeded(dataDirectory, report)),
    Effect.catchCause((cause) =>
      Effect.logError("Couldn't seed the demo", cause).pipe(
        Effect.andThen(Effect.sync(() => markDemoFailed(dataDirectory, Cause.pretty(cause)))),
      ),
    ),
  )

  return yield* Effect.never
})

export const runEveryday = (launcher: ReturnType<typeof followLauncher>) =>
  everydayDemo(launcher).pipe(
    Effect.provideService(UntilLimitMs, DEMO_WAIT_MINUTES * 60_000),
    Effect.tapCause((cause) => Console.error(Cause.pretty(cause))),
    Effect.provide(NodeSocket.layerWebSocketConstructor),
    Effect.provide(EventLoopStalls),
    Effect.scoped,
    runMain("backend", FetchHttpClient.layer),
  )
