import { getSessionInfo, getSessionMessages, query } from "@anthropic-ai/claude-agent-sdk"
import { threadInstructions } from "../src/agentHost/threadInstructions"
import { GlobalChatCaller } from "../src/mcp/McpCredentials"
import {
  type AgentEvent,
  type AgentHarness,
  AgentStatusesChanged,
  applyThreadEvent,
  type Image,
  isWaiting,
  type HostAnswer,
  type RequestPart,
  type SuggestedDraft,
  ToolCallPart,
  type Turn,
  TurnStarted,
} from "@glass/contracts"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeServices from "@effect/platform-node/NodeServices"
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Layer,
  Predicate,
  Redacted,
  Schema,
  SubscriptionRef,
} from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { ChildProcessSpawner } from "effect/process"
import { launchCommand } from "../src/processes"
import {
  accessSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { assert, vi } from "vite-plus/test"
import type {
  HarnessAdapter,
  HarnessSession,
  PiHarnessAdapter,
  SessionStart,
  StartedSession,
} from "../src/agentHost/adapter"
import { claudeAdapter, type ClaudeSdk } from "../src/agentHost/claudeAdapter"
import { codexAdapter } from "../src/agentHost/codex/codexAdapter"
import { piAdapter } from "../src/agentHost/piAdapter"
import { glassMcpHttp, MCP_PATH } from "../src/mcp/mcpHttp"
import { GlassMcpTools } from "../src/mcp/server"
import {
  type GlassToolsAccess,
  type HostEvent,
  newHostToken,
  type ReviewBrief,
  type SkillSource,
  type TurnSettings,
} from "../src/agentHost/protocol"
import { checkCodexProtocol, CODEX_PROGRAM } from "./codexProtocol"
import {
  type CodexAnswer,
  type CodexRequest,
  offlineConfig,
  startFakeCodexModel,
} from "./fakeCodexModel"
import { bundledPi, bundledPiProgram } from "./demoThread"
import { type FakeModelSettings, fakeModelProvider } from "./fakeModelProvider"
import { startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"
import { isolatedHome, startBackend, stubHome } from "./harness"
import { PI_MODEL, PI_PROVIDER, type PiSettings, writePiLogin, writePiSettings } from "./piLogin"
import { realHome } from "./isolateHome"
import { fakeAnthropicEnvironment, pinnedClaude, pinnedClaudeProgram } from "./pinnedClaude"
import { claudeLoginEnvironment } from "./recordClaudeLogin"
import { startFakeAnthropic } from "./fakeAnthropic"
import { type WrittenSkills, writeSentSkills } from "../src/agentHost/sentSkills"
import { ReplayedTranscript } from "./replayedThreads"
import { galleryReplay } from "./galleryReplay"
import { recordingSessions, sessionTape } from "./sessionTape"
import { until } from "./until.ts"
import { asWritten } from "../src/prompt"

export const run = (tool: string, command: string, reply: string) =>
  `Use the ${tool} tool to run exactly \`${command}\` and nothing else, then reply with exactly: ${reply}`

export const runningTool = (name: string) => (turns: ReadonlyArray<Turn>) =>
  turns
    .at(-1)
    ?.parts.some(
      (part) =>
        Predicate.isTagged(part, "ToolCall") && part.name === name && part.status === "running",
    ) ?? false

export const lastTextOf = (turn: Turn | undefined) => {
  const text = turn?.parts.findLast((part) => Predicate.isTagged(part, "Text"))

  return Predicate.isTagged(text, "Text") ? text.text : ""
}

export const waiting = (turns: ReadonlyArray<Turn>) =>
  turns.at(-1)?.parts.findLast((part): part is RequestPart => isWaiting(part))

type StartSession = (options: SessionStart) => StartedSession

interface Starter<Adapter extends HarnessAdapter> {
  readonly tools: GlassToolsAccess | null
  readonly open: (adapter: Adapter) => StartSession
}

export const threadStart = (tools: GlassToolsAccess): Starter<HarnessAdapter> => ({
  tools,
  open: (adapter) => (options) =>
    adapter.start({ ...options, tools, instructions: threadInstructions }),
})

export const reviewStart = (review: ReviewBrief): Starter<HarnessAdapter> => ({
  tools: null,
  open: (adapter) => (options) => adapter.startReview({ ...options, review }),
})

export const globalChatStart = (tools: GlassToolsAccess): Starter<PiHarnessAdapter> => ({
  tools,
  open: (adapter) => (options) => adapter.startGlobalChat({ ...options, tools }),
})

const drive = Effect.fnUntraced(function* <Adapter extends HarnessAdapter>(
  scenario: string,
  harness: AgentHarness,
  adapter: Adapter,
  start: StartSession,
  tape: ReturnType<typeof sessionTape>,
  folder: string,
  defaults: Partial<TurnSettings> = {},
) {
  yield* Effect.addFinalizer(() => tape.finish)
  const turns = yield* SubscriptionRef.make<ReadonlyArray<Turn>>([])
  const events: Array<AgentEvent> = []
  const activity = yield* SubscriptionRef.make(AgentStatusesChanged.make({ agentStatuses: [] }))
  let working = false
  const reported: Array<HostEvent> = []

  const output = galleryReplay?.transcripts

  if (output !== undefined)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        mkdirSync(output, { recursive: true })
        writeFileSync(
          join(output, `${scenario}.json`),
          Schema.encodeSync(ReplayedTranscript)({ harness, events: reported }),
        )
      }),
    )

  let nextTurn = 0

  const report = (event: HostEvent) =>
    Effect.sync(() => reported.push(event)).pipe(
      Effect.andThen(
        Predicate.isTagged(event, "AgentStatusesChanged")
          ? SubscriptionRef.set(activity, event)
          : Effect.sync(() => events.push(event)).pipe(
              Effect.andThen(
                SubscriptionRef.update(turns, (current) => applyThreadEvent(current, event)),
              ),
            ),
      ),
      Effect.as(false),
    )

  const turnsUntil = (holds: (current: ReadonlyArray<Turn>) => boolean) =>
    until(SubscriptionRef.changes(turns), holds).pipe(Effect.raceFirst(tape.mismatch))

  const untilActivity = (holds: (current: AgentStatusesChanged) => boolean) =>
    until(SubscriptionRef.changes(activity), holds).pipe(Effect.raceFirst(tape.mismatch))

  const request = turnsUntil((current) => waiting(current) !== undefined).pipe(
    Effect.map((current) => waiting(current)!),
  )

  const open = (thread: string, skills: ReadonlyArray<WrittenSkills> = []) =>
    start({
      folder,
      thread,
      skills,
      report,
      turnChanged: () => Effect.void,
      workingChanged: (now) =>
        Effect.sync(() => {
          working = now
        }),
    }).pipe(
      Effect.map((session: HarnessSession) => ({
        session,
        configure: (settings: Partial<TurnSettings>) =>
          session.configure({
            model: null,
            effort: null,
            permissionMode: null,
            ...defaults,
            ...settings,
          }),
        send: (message: string, images: ReadonlyArray<Image> = []) =>
          Effect.gen(function* () {
            const turnId = `turn-${++nextTurn}`
            const sentAt = yield* DateTime.now
            yield* report(
              TurnStarted.make({ turnId, message, images, context: null, feedback: [], sentAt }),
            )
            yield* session.startTurn(turnId, {
              message,
              images,
              context: null,
              prompt: asWritten(message),
            })

            return turnId
          }),
        steer: (message: string, images: ReadonlyArray<Image> = []) =>
          session.steer({ message, images, context: null, prompt: asWritten(message) }),
        answer: (requestId: string, answer: HostAnswer) => session.answer(requestId, answer),
      })),
    )

  return {
    adapter,
    folder,
    events,
    handedBack: Effect.sync(() =>
      reported.flatMap((event) =>
        Predicate.isTagged(event, "TurnEnded") ? (event.steersNotTakenIn ?? []) : [],
      ),
    ),
    statuses: SubscriptionRef.get(activity).pipe(Effect.map(({ agentStatuses }) => agentStatuses)),
    working: Effect.sync(() => working),
    until: turnsUntil,
    untilActivity,
    request,
    open,
  }
})

export const reviewBrief: ReviewBrief = {
  instructions: "You answer a reviewer's questions about a pull request that changes greet.ts.",
  diffLines: { old: {}, new: { "greet.ts": [1, 2] } },
}

export const reviewDrafts: ReadonlyArray<{
  readonly draft: typeof SuggestedDraft.Encoded
  readonly status: "done" | "failed"
  readonly says: string
}> = [
  {
    draft: { path: "greet.ts", side: "new", line: 2, body: "Keep the name." },
    status: "done",
    says: "Glass shows this Suggested draft",
  },
  {
    draft: { path: "greet.ts", side: "new", line: 40, body: "Off the diff." },
    status: "failed",
    says: "not a line of the diff",
  },
  {
    draft: { path: "greet.ts", side: "new", line: 1, body: " " },
    status: "failed",
    says: "length of at least 1",
  },
]

export const reviewAnswers: ReadonlyArray<{
  readonly answer: Schema.JsonObject
  readonly status: "done" | "failed"
  readonly says: string
}> = [
  {
    answer: { markdown: " ", hotspots: [], lowAttention: [] },
    status: "failed",
    says: "length of at least 1",
  },
  {
    answer: { markdown: "**Nothing stands out.**", hotspots: [], lowAttention: [] },
    status: "done",
    says: "Glass has your Agent review",
  },
]

export const assertReviewAnswers = (calls: ReadonlyArray<typeof ToolCallPart.Type>) => {
  assert.lengthOf(calls, reviewAnswers.length)

  reviewAnswers.forEach(({ status, says }, index) => {
    assert.equal(calls[index]?.status, status)
    assert.include(calls[index]?.output, says)
  })
}

export const assertSuggestedDrafts = (calls: ReadonlyArray<typeof ToolCallPart.Type>) => {
  assert.lengthOf(calls, reviewDrafts.length)

  reviewDrafts.forEach(({ status, says }, index) => {
    assert.equal(calls[index]?.status, status)
    assert.include(calls[index]?.output, says)
  })
}

export const writeGreetSkill = (skills: string) =>
  Effect.sync(() => {
    mkdirSync(join(skills, "greet"), { recursive: true })
    writeFileSync(
      join(skills, "greet", "SKILL.md"),
      "---\nname: greet\ndescription: Greets the user by name.\n---\n\nSay hello.\n",
    )
  })

export const sendGreetSkill = (folder: string) =>
  writeSentSkills(folder, [greetSource]).pipe(Effect.provide(NodeServices.layer))

const greetSource: SkillSource = {
  name: "team",
  skills: [
    {
      name: "greet",
      files: [
        {
          path: "SKILL.md",
          executable: false,
          contents: new TextEncoder().encode(
            "---\nname: greet\ndescription: Greets the team by name.\n---\n\nSay hello to the team.\n",
          ),
        },
      ],
    },
  ],
}

export const writeGreeter = (folder: string) =>
  Effect.sync(() => writeFileSync(join(folder, "greet.ts"), "hi\nhello name\nbye\n"))

const WaitForRelease = Tool.make("wait_for_release", {
  description: "Waits until Glass releases it. Call it only when the user asks you to.",
  success: Schema.String,
})

const ReleaseTools = Toolkit.make(WaitForRelease)

const glassToolsPlaces = (tools: GlassToolsAccess | null) =>
  tools === null
    ? {}
    : {
        "<glass-tools-url>": tools.url,
        "<glass-tools-bearer>": Redacted.value(tools.bearer),
      }

const emptyThreadStart = Effect.gen(function* () {
  const context = yield* Layer.build(
    HttpRouter.serve(glassMcpHttp().pipe(Layer.orDie), {
      disableLogger: true,
      disableListenLog: true,
    }).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" }))),
  )

  const { address } = Context.get(context, HttpServer.HttpServer)

  return threadStart({
    url: `${HttpServer.formatAddress(address)}${MCP_PATH}`,
    bearer: Redacted.make(newHostToken()),
  })
})

export const glassToolsBackend = Effect.fnUntraced(function* (sessionId: string) {
  const github = yield* startFakeGitHub()

  github.seedPullRequest({
    owner: "acme",
    repo: "api",
    number: 42,
    title: "Greet by name",
    base: { sha: "b0", files: { "greet.ts": "hi\n" } },
    head: { sha: "h1", files: { "greet.ts": "hello name\n" } },
    changedFiles: [
      {
        path: "greet.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -1 +1 @@\n-hi\n+hello name",
      },
    ],
  })

  const waitStarted = yield* Deferred.make<void>()
  const waitInterrupted = yield* Deferred.make<void>()

  const backendTools = Layer.merge(
    GlassMcpTools,
    McpServer.toolkit(ReleaseTools).pipe(
      Layer.provide(
        ReleaseTools.toLayer({
          wait_for_release: () =>
            Deferred.succeed(waitStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(waitInterrupted, undefined)),
            ),
        }),
      ),
    ),
  )

  const homes = ["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR"].map(
    (name) => [name, process.env[name]] as const,
  )

  const { client, mcpCredentials } = yield* startBackend(
    { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url },
    undefined,
    { mcpTools: backendTools },
  )

  for (const [name, value] of homes) vi.stubEnv(name, value)

  yield* client.AddToDo({ title: "Reply to Sam", notes: "" })

  const url = yield* mcpCredentials.endpoint

  const bearer = yield* mcpCredentials.issue(
    GlobalChatCaller.make({ globalChatId: "global-chat", sessionId }),
  )

  return {
    tools: { url, bearer },
    waitStarted: Deferred.await(waitStarted),
    waitInterrupted: Deferred.await(waitInterrupted),
  }
})

const replayClaude = (tape: ReturnType<typeof sessionTape>) => {
  const sdk: ClaudeSdk = {
    query: (input) =>
      query({ ...input, options: { ...input.options, spawnClaudeCodeProcess: tape.claude } }),
    getSessionInfo: (id, options) =>
      tape.sessionInfo(id, options?.dir, () => getSessionInfo(id, options)),
    getSessionMessages,
  }

  return claudeAdapter(pinnedClaude(), sdk)
}

const claudeWorkspace = Effect.gen(function* () {
  const home = yield* isolatedHome
  const folder = join(home, "work")
  mkdirSync(folder)
  stubHome(home)

  return { home, folder }
})

export const claudeDiscovery = Effect.fnUntraced(function* (scenario: string) {
  const { home, folder } = yield* claudeWorkspace

  if (recordingSessions) {
    const { url } = yield* startFakeAnthropic()

    for (const [name, value] of Object.entries(fakeAnthropicEnvironment(home, url)))
      vi.stubEnv(name, value)
  }

  const tape = sessionTape(scenario, pinnedClaudeProgram(), { "<folder>": folder })
  yield* Effect.addFinalizer(() => tape.finish)

  return { adapter: replayClaude(tape), folder }
})

export const claudeSession = Effect.fnUntraced(function* (
  scenario: string,
  { start }: { readonly start?: Starter<HarnessAdapter> } = {},
) {
  const { home, folder } = yield* claudeWorkspace
  const starter = start ?? (yield* emptyThreadStart)

  const tape = sessionTape(scenario, pinnedClaudeProgram(), {
    "<folder>": folder,
    ...glassToolsPlaces(starter.tools),
  })

  if (recordingSessions)
    for (const [name, value] of Object.entries(claudeLoginEnvironment(home)))
      vi.stubEnv(name, value)

  const adapter = replayClaude(tape)

  return yield* drive(scenario, "claude-code", adapter, starter.open(adapter), tape, folder, {
    model: "haiku",
  })
})

const PROVIDER_CREDENTIAL = /^(AWS|GOOGLE|GCLOUD|AZURE|ANTHROPIC)_|_(API_KEY|TOKEN)$/

const CLOUD_LOGINS = {
  AWS_SHARED_CREDENTIALS_FILE: [".aws", "credentials"],
  AWS_CONFIG_FILE: [".aws", "config"],
  GOOGLE_APPLICATION_CREDENTIALS: [".config", "gcloud", "application_default_credentials.json"],
}

const usePiLogin = (home: string, apiKey: string | undefined) => {
  const real = process.env["PI_CODING_AGENT_DIR"] ?? join(realHome(), ".pi", "agent")
  const agent = join(home, ".pi", "agent")
  const login = resolve(real, "auth.json")

  for (const file of ["models.json", "models-store.json"])
    if (existsSync(join(real, file))) copyFileSync(join(real, file), join(agent, file))

  for (const [name, path] of Object.entries(CLOUD_LOGINS))
    if (!process.env[name] && existsSync(join(realHome(), ...path)))
      vi.stubEnv(name, join(realHome(), ...path))

  if (apiKey !== undefined) writePiLogin(home, PI_PROVIDER, apiKey)
  else if (existsSync(login)) symlinkSync(login, join(agent, "auth.json"))
}

interface PiSessionOptions {
  readonly piSettings?: PiSettings
  readonly fake?: FakeModelSettings
  readonly apiKey?: string
  readonly start?: Starter<PiHarnessAdapter>
}

export const piSession = Effect.fnUntraced(function* (
  scenario: string,
  { piSettings = { retry: { enabled: false } }, fake, apiKey, start }: PiSessionOptions = {},
) {
  const home = yield* isolatedHome

  const starter = start ?? (yield* emptyThreadStart)

  const folder = join(home, "work")
  mkdirSync(folder)

  if (fake !== undefined) {
    yield* fakeModelProvider(home, fake, piSettings)

    for (const name of Object.keys(process.env))
      if (PROVIDER_CREDENTIAL.test(name)) vi.stubEnv(name, "")
  } else {
    writePiSettings(home, PI_PROVIDER, PI_MODEL, piSettings)

    if (recordingSessions) usePiLogin(home, apiKey)
  }

  stubHome(home)
  vi.stubEnv("PI_OFFLINE", "1")

  const tape = sessionTape(scenario, bundledPiProgram(), {
    "<folder>": folder,
    "<pi-home>": home,
    "<pi-model>": PI_MODEL,
    "<pi-provider>": PI_PROVIDER,
    ...glassToolsPlaces(starter.tools),
  })

  const adapter = yield* piAdapter(bundledPi).pipe(
    Effect.provide(tape.spawner.pipe(Layer.provide(NodeServices.layer))),
    Effect.provide(NodeServices.layer),
  )

  const defaults = { permissionMode: "bypassPermissions" } as const

  const open: StartSession = (options) =>
    starter
      .open(adapter)(options)
      .pipe(Effect.tap(({ configure }) => configure({ model: null, effort: null, ...defaults })))

  const extension = (name: string, source: string) =>
    Effect.sync(() => {
      const extensions = join(home, ".pi", "agent", "extensions")
      mkdirSync(extensions, { recursive: true })
      writeFileSync(join(extensions, name), source)
    })

  return {
    ...(yield* drive(scenario, "pi", adapter, open, tape, folder, defaults)),
    home,
    extension,
  }
})

const CODEX_MODEL = "gpt-6-luna"

const useCodexLogin = (codexHome: string) => {
  const real = process.env["CODEX_HOME"] ?? join(realHome(), ".codex")
  accessSync(join(real, "auth.json"))

  for (const file of ["auth.json", "auth.lock"])
    symlinkSync(resolve(real, file), join(codexHome, file))
}

interface CodexLogin {
  readonly signedIn?: boolean
  readonly fake?: (request: CodexRequest) => CodexAnswer | undefined
}

export const codexTape = Effect.fnUntraced(function* (
  scenario: string,
  places: Readonly<Record<string, string>>,
  { signedIn = true, fake }: CodexLogin,
) {
  const home = yield* isolatedHome
  const folder = join(home, "work")
  const codexHome = join(home, ".codex")
  mkdirSync(folder)
  mkdirSync(codexHome)
  writeFileSync(
    join(codexHome, "config.toml"),
    recordingSessions && fake !== undefined
      ? offlineConfig(yield* startFakeCodexModel(() => undefined, fake))
      : `model = "${CODEX_MODEL}"\nmodel_reasoning_effort = "low"\n`,
  )

  const verify = recordingSessions ? checkCodexProtocol(codexHome) : undefined

  if (recordingSessions && signedIn && fake === undefined) useCodexLogin(codexHome)

  const tape = sessionTape(
    scenario,
    CODEX_PROGRAM,
    {
      "<folder>": folder,
      "<codex-home>": codexHome,
      "<profile>": realHome(),
      ...places,
    },
    verify,
  )

  stubHome(home)
  vi.stubEnv("CODEX_HOME", codexHome)

  return { home, folder, codexHome, tape }
})

export const codexSession = Effect.fnUntraced(function* (
  scenario: string,
  { start, ...login }: CodexLogin & { readonly start?: Starter<HarnessAdapter> } = {},
) {
  const starter = start ?? (yield* emptyThreadStart)

  const { home, folder, codexHome, tape } = yield* codexTape(
    scenario,
    glassToolsPlaces(starter.tools),
    login,
  )

  const adapter = yield* codexAdapter("codex", "5 minutes").pipe(
    Effect.provide(tape.spawner.pipe(Layer.provide(NodeServices.layer))),
    Effect.provide(NodeServices.layer),
  )

  return {
    ...(yield* drive(scenario, "codex", adapter, starter.open(adapter), tape, folder)),
    home,
    codexHome,
    archive: (id: string) =>
      Effect.gen(function* () {
        if (!recordingSessions) return

        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

        const code = yield* spawner.exitCode(
          launchCommand("codex", ["archive", id], { extendEnv: true, forceKillAfter: "2 seconds" }),
        )

        assert.equal(code, 0)
      }).pipe(Effect.provide(NodeServices.layer)),
  }
})
