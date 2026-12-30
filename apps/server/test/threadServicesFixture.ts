import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import {
  defaultHarnessSettings,
  AgentModels,
  type ThreadPlace,
  applyTranscriptUpdate,
  type ChangedFile,
  emptyTranscript,
  FollowedRepository,
  type SentMessage,
  type HostAnswer,
  type Transcript,
  type RequestNotWaiting,
  localPlace,
} from "@glass/contracts"
import {
  ConfigProvider,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Ref,
  Scope,
  Stream,
} from "effect"
import { RpcTest } from "effect/rpc"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { SqlClient } from "effect/sql"
import type { HarnessSession, PiHarnessAdapter, SessionStart } from "../src/agentHost/adapter"
import type { DeliveredTurn } from "../src/agentHost/deliveredMessage"
import { Changes } from "../src/Changes"
import { FolderFiles } from "../src/agentHost/FolderFiles"
import { AgentHostHandlers } from "../src/agentHost/handlers"
import { HostThreads } from "../src/agentHost/HostThreads"
import { fixedHarnesses } from "./hostHarnesses"
import { HostGlassTools } from "../src/agentHost/HostGlassTools"
import { Journal } from "../src/agentHost/Journal"
import {
  AgentHostRpcs,
  type HostThreadError,
  type HostEvent,
  type TurnSettings,
} from "../src/agentHost/protocol"
import { ActivityLog } from "../src/ActivityLog"
import { ThreadNames, type ThreadNameAnswer } from "../src/ThreadNames"
import { Threads } from "../src/Threads"
import { ThreadTurns } from "../src/ThreadTurns"
import { FeedbackNotes } from "../src/FeedbackNotes"
import { LeadNotes } from "../src/LeadNotes"
import { followJournal, greet, journalOn } from "../src/hostJournal"
import { migrationLoader } from "../src/Migrations"
import { Plugins } from "../src/Plugins"
import { Sandboxes } from "../src/Sandboxes"
import { GlassToolRelay } from "../src/mcp/GlassToolRelay"
import { LocalSkills } from "../src/LocalSkills"
import { Checkouts } from "../src/Checkouts"
import { ServerConfig } from "../src/ServerConfig"
import { GitHubClient } from "../src/github/GitHubClient"
import { LocalPlacement } from "../src/LocalPlacement"
import { ToDos } from "../src/ToDos"
import { LeadThreads } from "../src/LeadThreads"
import { Subscriptions } from "../src/Subscriptions"
import { EventLog } from "../src/EventLog"
import { Transcripts } from "../src/Transcripts"
import { WorktreeSetup } from "../src/WorktreeSetup"
import { isolatedHome } from "./harness"
import { inProcessSandboxes } from "./inProcessSandboxes"
import { reportingTurns } from "./reportingTurns"
import { until } from "./until.ts"

export class SqlStepGate extends Context.Service<
  SqlStepGate,
  {
    readonly statement: RegExp
    readonly held: Deferred.Deferred<void>
    readonly release: Deferred.Deferred<void>
    readonly writes: Ref.Ref<number>
  }
>()("@glass/test/SqlStepGate") {}

export class SqlTransactionGate extends Context.Service<
  SqlTransactionGate,
  { readonly entering: Effect.Effect<void> }
>()("@glass/test/SqlTransactionGate") {}

export class TranscriptRemoveProbe extends Context.Service<
  TranscriptRemoveProbe,
  { readonly entered: Deferred.Deferred<void> }
>()("@glass/test/TranscriptRemoveProbe") {}

const gateTransactions = (inner: SqlClient.SqlClient, entering: Effect.Effect<void>) =>
  Object.assign(
    (strings: TemplateStringsArray, ...args: Array<unknown>) => inner(strings, ...args),
    inner,
    {
      withTransaction: <R, E, A>(effect: Effect.Effect<A, E, R>) =>
        entering.pipe(Effect.andThen(inner.withTransaction(effect))),
    },
  )

const holdSqlClient = (
  inner: SqlClient.SqlClient,
  { statement, held, release, writes }: typeof SqlStepGate.Service,
) => {
  const holdAfterQuery = Effect.gen(function* () {
    const count = yield* Ref.updateAndGet(writes, (n) => n + 1)

    yield* Deferred.succeed(held, undefined)

    if (count === 1) yield* Deferred.await(release)
  })

  return Object.assign((strings: TemplateStringsArray, ...args: Array<unknown>) => {
    const query = inner(strings, ...args)
    const [text] = query.compile()

    return statement.test(text) ? Effect.tap(query, holdAfterQuery) : query
  }, inner)
}

interface Started {
  readonly threadId: string
  readonly turnId: string
  readonly input: DeliveredTurn
  readonly settings: TurnSettings
  readonly emit: (event: HostEvent) => Effect.Effect<void>
}

export const newThread = (message: string) => ({
  checkout: {
    repository: new FollowedRepository({ owner: "glass-test", repo: "greeter" }),
    baseBranch: "main",
  },
  message,
  images: [],
  localSkills: false,
  harness: "claude-code" as const,
  model: null,
  effort: null,
  place: localPlace,
})

export const newLead = {
  ...newThread(""),
  permissionMode: null,
  name: "Greeter",
  lead: { mark: "compass" as const, color: "violet" as const },
}

export const noneSettled = () => Effect.succeed(false)

export const sendTo = (threads: Threads["Service"], threadId: string, message: SentMessage) =>
  threads.reply({ threadId, messageId: randomUUID(), ...message, feedback: [] })

export const threadServicesFixture = Effect.gen(function* () {
  const home = yield* isolatedHome

  const sqlite = yield* Layer.build(
    SqliteMigrator.layer({ loader: migrationLoader }).pipe(
      Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
    ),
  )

  const stepGate = yield* Effect.serviceOption(SqlStepGate)
  const transactionGate = yield* Effect.serviceOption(SqlTransactionGate)
  const removeProbe = yield* Effect.serviceOption(TranscriptRemoveProbe)

  const inner = Context.get(sqlite, SqlClient.SqlClient)
  const stepped = Option.isNone(stepGate) ? inner : holdSqlClient(inner, stepGate.value)

  const database = Context.add(
    sqlite,
    SqlClient.SqlClient,
    Option.isNone(transactionGate)
      ? stepped
      : gateTransactions(stepped, transactionGate.value.entering),
  )

  const transcriptsLayer = Option.match(removeProbe, {
    onNone: () => Transcripts.layer,
    onSome: ({ entered }) =>
      Layer.effect(
        Transcripts,
        Effect.gen(function* () {
          const real = yield* Transcripts

          return Transcripts.of({
            ...real,
            remove: (threadId, effect) =>
              Deferred.succeed(entered, undefined).pipe(
                Effect.andThen(real.remove(threadId, effect)),
              ),
          })
        }),
      ).pipe(Layer.provide(Transcripts.layer)),
  })

  const started = yield* Queue.unbounded<Started>()
  const answers: Array<{ readonly requestId: string; readonly answer: HostAnswer }> = []
  const stops: Array<string> = []
  const stopsRefused = new Set<string>()
  const discarded: Array<string> = []
  const taskStops: Array<{ readonly threadId: string; readonly taskId: string }> = []
  const steers: Array<{ readonly threadId: string; readonly message: string }> = []
  const changesAsked: Array<{ readonly folder: string; readonly baseRef: string }> = []
  let changed: ReadonlyArray<ChangedFile> = []
  let uncommitted = false
  const starts: Array<string> = []
  const exits = new Map<string, Deferred.Deferred<void>>()
  let starting: Deferred.Deferred<void> | null = null
  let accepting: Deferred.Deferred<void> | null = null

  let readingSkills: {
    readonly reached: Deferred.Deferred<void>
    readonly done: Deferred.Deferred<void>
  } | null = null

  let placing: Effect.Effect<void> = Effect.void

  let nextAnswer: Effect.Effect<void, HostThreadError | RequestNotWaiting> = Effect.void
  let suggestion: Effect.Effect<Option.Option<ThreadNameAnswer>> = Effect.succeedNone
  let takenBranches: ReadonlyArray<string> = []
  const models = Effect.succeed(new AgentModels({ defaultModel: null, models: [] }))

  const startSession = ({ thread, report, turnChanged }: SessionStart) =>
    Effect.gen(function* () {
      starts.push(thread)

      if (starting !== null) yield* Deferred.await(starting)

      const exited = yield* Deferred.make<void>()
      exits.set(thread, exited)
      let settings: TurnSettings = { model: null, effort: null, permissionMode: null }

      return {
        configure: (next) =>
          Effect.sync(() => {
            settings = next
          }),
        startTurn: (turnId, input) =>
          turnChanged(turnId).pipe(
            Effect.andThen(
              Queue.offer(started, {
                threadId: thread,
                turnId,
                input,
                settings,
                emit: reportingTurns(report, turnChanged),
              }),
            ),
            Effect.andThen(
              Effect.suspend(() =>
                accepting === null ? Effect.void : Effect.interruptible(Deferred.await(accepting)),
              ),
            ),
            Effect.as("taken" as const),
          ),
        steer: ({ message }) =>
          Effect.sync(() => {
            steers.push({ threadId: thread, message })
          }),
        stopBackgroundTask: (taskId) =>
          Effect.sync(() => {
            taskStops.push({ threadId: thread, taskId })
          }),
        stopTurn: () =>
          Effect.suspend(() => {
            if (stopsRefused.has(thread)) return Effect.die(`${thread} won't stop`)

            stops.push(thread)

            return Effect.succeed(true)
          }),
        answer: (requestId, answer) =>
          Effect.suspend(() => {
            answers.push({ requestId, answer })

            return nextAnswer
          }),
        commands: Effect.succeed([{ name: "greet", description: thread }]),
        closed: Deferred.await(exited),
        stopped: Deferred.isDone(exited),
        runningTurn: Effect.succeed(null),
      } satisfies HarnessSession
    })

  const adapter: PiHarnessAdapter = {
    models,
    commands: (folder) => Effect.succeed([{ name: "greet", description: folder }]),
    start: startSession,
    startReview: startSession,
    startGlobalChat: startSession,
  }

  const checkedOut = new Map<string, string>()

  const changes = Changes.of({
    since: (folder, baseRef) =>
      Effect.sync(() => {
        changesAsked.push({ folder, baseRef })

        return changed
      }),
    uncommitted: () => Effect.sync(() => uncommitted),
    branch: (folder) => Effect.sync(() => checkedOut.get(folder) ?? folder),
    readBranch: (folder) =>
      Effect.sync(() => ({
        branch: checkedOut.get(folder) ?? folder,
        visited: [],
        commit: "head",
      })),
    useBranch: (folder, from, branch) =>
      Effect.sync(() => {
        const current = checkedOut.get(folder) ?? folder

        if (current === from) checkedOut.set(folder, branch)

        return checkedOut.get(folder) ?? folder
      }),
    searchFiles: () => Effect.succeed([]),
  })

  const hostServices = () =>
    Layer.mergeAll(
      HostThreads.layer.pipe(
        Layer.provideMerge(fixedHarnesses({ "claude-code": adapter, pi: adapter, codex: adapter })),
        Layer.provideMerge(HostGlassTools.layer),
        Layer.provideMerge(Journal.layer),
        Layer.provide(NodeFileSystem.layer),
      ),
      Layer.succeed(Changes, changes),
      FolderFiles.layer.pipe(Layer.provide(NodeFileSystem.layer)),
    )

  const sandboxes = yield* inProcessSandboxes(hostServices)
  yield* Effect.addFinalizer(() => sandboxes.closeAll)

  const boot = Effect.gen(function* () {
    const scope = yield* Scope.make()
    yield* Effect.addFinalizer((exit) => Scope.close(scope, exit))

    const build = Effect.gen(function* () {
      const hostContext = yield* Layer.build(hostServices())
      yield* Context.get(hostContext, HostGlassTools).listening(0)

      const client = yield* RpcTest.makeClient(AgentHostRpcs).pipe(
        Effect.provide(AgentHostHandlers),
        Effect.provideContext(hostContext),
      )

      yield* client
        .ConfigureHarnesses({ harnesses: defaultHarnessSettings, probe: "all" })
        .pipe(Effect.orDie)

      const placement = LocalPlacement.of({
        harnesses: client.WatchHarnesses().pipe(Stream.orDie),
        refreshHarness: (harness) => client.RecheckHarness({ harness }).pipe(Effect.orDie),
        commands: (harness) =>
          client
            .ListCommands({ harness, folder: "checkout", skills: [], threadId: null })
            .pipe(Effect.orDie),
        defaultBranch: () => Effect.succeed(null),
        branches: () => Effect.succeed([]),
        files: () => Effect.succeed([]),
        place: (_threadId, _checkout, branch) =>
          Effect.suspend(() => placing).pipe(
            Effect.as({
              folder: join(home, branch),
              discard: Effect.sync(() => {
                discarded.push(branch)
              }),
            }),
          ),
        takenBranches: () => Effect.succeed([]),
        prepareHost: () => Effect.succeed(client),
        hostIfPrepared: () => Effect.succeedSome(client),
        connectedHost: () => Effect.succeedSome(client),
        baseRef: () => Effect.succeed("main"),
        remove: () => Effect.void,
        subscribeLost: Effect.succeed(Stream.never),
        resume: Effect.succeed(new Set()),
      })

      const services = yield* Layer.build(
        Threads.layer.pipe(
          Layer.provideMerge(
            Sandboxes.layer.pipe(
              Layer.provide(Layer.mock(GlassToolRelay)({ tools: Effect.succeed([]) })),
              Layer.provide(
                Layer.succeed(
                  Plugins,
                  Plugins.of({ sandboxProviders: new Map([["fake", sandboxes.provider]]) }),
                ),
              ),
              Layer.provide(NodeSocket.layerWebSocketConstructor),
              Layer.provide(
                Layer.mock(GitHubClient)({
                  repositoryBranches: () => Effect.sync(() => takenBranches),
                }),
              ),
              Layer.provide(
                ServerConfig.layer.pipe(
                  Layer.provide(
                    ConfigProvider.layer(
                      ConfigProvider.fromEnvRecord({
                        GLASS_PORT: "0",
                        GLASS_TOKEN: "unused",
                        GLASS_HOME: home,
                      }),
                    ),
                  ),
                ),
              ),
            ),
          ),
          Layer.provide(
            Layer.mock(LocalSkills)({
              source: () =>
                Effect.suspend(() =>
                  readingSkills === null
                    ? Effect.void
                    : Deferred.succeed(readingSkills.reached, undefined).pipe(
                        Effect.andThen(Deferred.await(readingSkills.done)),
                      ),
                ).pipe(Effect.as(Option.none())),
            }),
          ),
          Layer.provide(ThreadTurns.layer),
          Layer.provide(FeedbackNotes.layer),
          Layer.provide(LeadNotes.layer),
          Layer.provide(Subscriptions.layer.pipe(Layer.provide(EventLog.layer))),
          Layer.provideMerge(transcriptsLayer),
          Layer.provide(Layer.succeed(LocalPlacement, placement)),
          Layer.provide(Layer.mock(WorktreeSetup)({ run: () => Effect.succeed(null) })),
          Layer.provideMerge(ToDos.layer),
          Layer.provideMerge(LeadThreads.layer),
          Layer.provide(
            ServerConfig.layer.pipe(
              Layer.provide(
                ConfigProvider.layer(
                  ConfigProvider.fromEnvRecord({
                    GLASS_PORT: "0",
                    GLASS_TOKEN: "unused",
                    GLASS_HOME: home,
                  }),
                ),
              ),
            ),
          ),
          Layer.provide(Layer.mock(ActivityLog)({ record: () => Effect.void })),
          Layer.provide(Layer.mock(Checkouts)({})),
          Layer.provide(Layer.succeed(ThreadNames, ThreadNames.of({ suggest: () => suggestion }))),
          Layer.provide(NodeFileSystem.layer),
        ),
      )

      const transcripts = Context.get(services, Transcripts)
      const host = yield* greet(client)
      yield* followJournal(
        (threadId, events) => transcripts.save(threadId, events),
        journalOn(client, { host, saved: 0 }),
      ).pipe(Effect.forkScoped)

      return {
        threads: Context.get(services, Threads),
        leadThreads: Context.get(services, LeadThreads),
        transcripts,
        sandboxes: Context.get(services, Sandboxes),
        toDos: Context.get(services, ToDos),
      }
    }).pipe(Effect.provideContext(database), Scope.provide(scope))

    const built = yield* build

    return {
      threads: built.threads,
      leadThreads: built.leadThreads,
      transcripts: built.transcripts,
      sandboxProviders: built.sandboxes.providers,
      sandboxesService: built.sandboxes,
      toDos: built.toDos,
      close: Scope.close(scope, Exit.void),
    }
  })

  const running = yield* boot

  const transcript = (
    threadId: string,
    arrived: (value: Transcript) => boolean,
    threads = running.threads,
  ) =>
    until(
      threads.transcript(threadId).pipe(Stream.scan(() => emptyTranscript, applyTranscriptUpdate)),
      arrived,
    )

  return {
    ...running,
    sql: Context.get(database, SqlClient.SqlClient),
    answers,
    stops,
    discarded,
    taskStops,
    starts,
    steers,
    sandboxes,
    changesAsked,
    setChanges: (next: {
      readonly files: ReadonlyArray<ChangedFile>
      readonly uncommitted: boolean
    }) =>
      Effect.sync(() => {
        changed = next.files
        uncommitted = next.uncommitted
      }),
    started: Queue.take(started),
    suggestName: (next: Effect.Effect<Option.Option<ThreadNameAnswer>>) =>
      Effect.sync(() => {
        suggestion = next
      }),
    refuseStop: (threadId: string) =>
      Effect.sync(() => {
        stopsRefused.add(threadId)
      }),
    takeBranches: (taken: ReadonlyArray<string>) =>
      Effect.sync(() => {
        takenBranches = taken
      }),
    failAnswers: (error: HostThreadError | RequestNotWaiting) =>
      Effect.sync(() => {
        nextAnswer = Effect.fail(error)
      }),
    holdStart: Deferred.make<void>().pipe(
      Effect.map((gate) => {
        starting = gate
      }),
    ),
    whilePlacing: (effect: Effect.Effect<void>) =>
      Effect.sync(() => {
        placing = effect
      }),
    holdLocalSkills: Effect.gen(function* () {
      const held = { reached: yield* Deferred.make<void>(), done: yield* Deferred.make<void>() }
      readingSkills = held

      return {
        reached: Deferred.await(held.reached),
        release: Deferred.succeed(held.done, undefined).pipe(Effect.asVoid),
      }
    }),
    holdAcceptance: Deferred.make<void>().pipe(
      Effect.map((gate) => {
        accepting = gate

        return gate
      }),
    ),
    releaseStart: Effect.suspend(() =>
      starting === null ? Effect.void : Deferred.succeed(starting, undefined).pipe(Effect.asVoid),
    ),
    exit: (threadId: string) =>
      Effect.suspend(() => {
        const exited = exits.get(threadId)

        return exited === undefined ? Effect.void : Deferred.succeed(exited, undefined)
      }).pipe(Effect.asVoid),
    transcript,
    create: (
      permissionMode: TurnSettings["permissionMode"] = null,
      harness: "claude-code" | "pi" = "claude-code",
      place: ThreadPlace = localPlace,
      localSkills = false,
    ) =>
      running.threads.create({
        ...newThread("Start"),
        localSkills,
        harness,
        permissionMode,
        place,
      }),
    restart: running.close.pipe(Effect.andThen(boot)),
    restartAfter: <E>(whileClosed: Effect.Effect<void, E>) =>
      running.close.pipe(Effect.andThen(whileClosed), Effect.andThen(boot)),
  }
})
