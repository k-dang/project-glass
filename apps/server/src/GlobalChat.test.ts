import { randomUUID } from "node:crypto"
import { assert, it } from "@effect/vitest"
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import {
  ThreadContext,
  AnswerQuestion,
  PullRequestContext,
  PullRequestRef,
  Revision,
  TextPart,
  localPlace,
  TurnDone,
  TurnFailed,
  TurnCutOff,
  TurnStopped,
  type Turn,
  applyTranscriptUpdate,
  emptyTranscript,
} from "@glass/contracts"
import {
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
  Scope,
  Stream,
} from "effect"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { RpcTest } from "effect/rpc"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { watchDeadlines } from "../test/deadlines"
import { AgentHostRpcs, HOST_PROTOCOL } from "./agentHost/protocol"
import type { HostClient } from "./Placement"
import { ThreadTurns } from "./ThreadTurns"
import { GlobalChat } from "./GlobalChat"
import { HOST_CONTROL_DEADLINE, HOST_DIDNT_ANSWER } from "./hostControl"
import { LocalAgentHost } from "./LocalAgentHost"
import { McpCredentials } from "./mcp/McpCredentials"
import { migrationLoader } from "./Migrations"
import { ServerConfig } from "./ServerConfig"
import { ToDos } from "./ToDos"
import { Transcripts } from "./Transcripts"
import {
  threadsFixture,
  calledBy,
  glassCalls,
  globalTurns,
  holding,
  lastText,
  repository,
  sendGlobal,
  settled,
  watchGlobal,
} from "../test/threadsFixture"
import { runningHost } from "../test/agentHostProcesses"
import { interruptedAt, signaled, type SqlWrite } from "../test/signalingSqlClient"
import { until } from "../test/until"

const onPullRequest = PullRequestContext.make({
  pullRequest: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 }),
  revision: new Revision({ base: "b0", head: "h1" }),
})

it.live("keeps each message's captured context with its Turn, including once it was queued", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture

    const onThread = ThreadContext.make({
      threadId: "agent-1",
      name: "agent/swift-otter",
    })

    yield* sendGlobal(f.client, "hold:first", onPullRequest)
    yield* globalTurns(f.client, holding)
    yield* sendGlobal(f.client, "Next", onThread)
    const { queued } = yield* watchGlobal(f.client, (transcript) => transcript.queued.length === 1)

    assert.deepStrictEqual(queued[0]?.context, onThread)

    yield* f.release("first")
    const turns = yield* globalTurns(f.client, settled(2))

    assert.deepStrictEqual(
      turns.map(({ context }) => context),
      [onPullRequest, onThread],
    )
  }),
)

it.live(
  "restores the transcript, Unsent message, and model after a relaunch, with the running Turn cut off",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const model = { model: "scripted", effort: null }
      const unsent = { message: "Still writing", images: [] }

      yield* f.client.ChangeGlobalChatModel(model)
      yield* sendGlobal(f.client, "hold:never", onPullRequest)
      yield* globalTurns(f.client, holding)
      yield* f.client.SaveGlobalUnsentMessage(unsent)

      const restarted = yield* f.restart

      assert.deepStrictEqual(yield* restarted.GetGlobalChatModel(), model)
      assert.deepStrictEqual(yield* restarted.GetGlobalUnsentMessage(), unsent)

      yield* sendGlobal(restarted, "After")
      const turns = yield* globalTurns(restarted, settled(2))

      assert.deepStrictEqual(
        turns.map(({ ended }) => ended?.ending),
        [TurnCutOff.make({}), TurnDone.make({})],
      )
      assert.deepStrictEqual(turns[0]?.context, onPullRequest)
      assert.deepStrictEqual(lastText(turns[1]), TextPart.make({ text: "Reply to: After" }))
    }),
)

it.live(
  "gives each start of pi a fresh credential, revoking the last when the agent host stops",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.AddToDo({ title: "Reply to Sam", notes: "" })

      yield* sendGlobal(f.client, "hold:never")
      yield* globalTurns(f.client, holding)

      const host = runningHost(f.home)
      process.kill(host, "SIGKILL")
      yield* globalTurns(f.client, settled(1))

      yield* sendGlobal(f.client, "call-ended:list_to_dos")
      yield* sendGlobal(f.client, "call:list_to_dos")
      const [, ended, restarted] = yield* globalTurns(f.client, settled(3))

      assert.deepStrictEqual(calledBy(ended), { status: "failed", text: "Refused with 401" })
      assert.deepStrictEqual(
        glassCalls(restarted)?.map(({ status }) => status),
        ["done"],
      )
      assert.include(glassCalls(restarted)?.[0]?.output, "Reply to Sam")
    }),
)

it.live("leaves a Thread it created running when its own Turn stops", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

    const newThread = {
      repository: { owner: repository.owner, repo: repository.repo },
      baseBranch: "main",
      place: localPlace,
      harness: "pi",
      model: null,
      effort: null,
      message: "hold:agent",
    }

    yield* sendGlobal(f.client, `call:create_thread ${JSON.stringify(newThread)}\nhold:never`)
    yield* globalTurns(f.client, holding)
    const [created] = yield* f.threads
    assert.isDefined(created)
    yield* f.transcript(created.id, holding)

    yield* f.client.StopGlobalTurn()
    const [stopped] = yield* globalTurns(f.client, settled(1))

    assert.deepStrictEqual(stopped?.ended?.ending, TurnStopped.make({}))
    assert.deepStrictEqual(
      glassCalls(stopped)?.map(({ status }) => status),
      ["done"],
    )

    yield* f.release("agent")
    const [worked] = yield* f.transcript(created.id, settled(1))

    assert.deepStrictEqual(worked?.ended?.ending, TurnDone.make({}))
  }),
)

const shownSession = (turn: Turn | undefined) => {
  const [shown] = turn?.parts ?? []

  return Predicate.isTagged(shown, "Text") ? shown.text : undefined
}

it.live("reopens the same Global chat session from its stored working directory", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* sendGlobal(f.client, "show the session")
    const [before] = yield* globalTurns(f.client, settled(1))
    const session = shownSession(before)
    assert.isDefined(session)
    assert.isTrue(existsSync(join(f.home, ".project-glass", "global-conversation")))

    const reopened = yield* f.restart
    yield* sendGlobal(reopened, "show the session")
    const [, after] = yield* globalTurns(reopened, settled(2))
    assert.equal(shownSession(after), session)
  }),
)

it.live(
  "starts fresh in a new pi session, carrying over the model and Unsent message and keeping the old transcript readable",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const model = { model: "scripted", effort: null }
      const unsent = { message: "Still writing", images: [] }

      yield* f.client.ChangeGlobalChatModel(model)
      yield* sendGlobal(f.client, "show the session")
      const [before] = yield* globalTurns(f.client, settled(1))
      yield* f.client.SaveGlobalUnsentMessage(unsent)

      yield* f.client.StartGlobalChatFresh()

      assert.deepStrictEqual(yield* globalTurns(f.client, () => true), [])
      assert.deepStrictEqual(yield* f.client.GetGlobalChatModel(), model)
      assert.deepStrictEqual(yield* f.client.GetGlobalUnsentMessage(), unsent)

      yield* sendGlobal(f.client, "show the session")
      const [after] = yield* globalTurns(f.client, settled(1))
      const [ended, ...earlier] = yield* f.client.ListEndedGlobalChatSessions()

      assert.isDefined(ended)
      assert.deepStrictEqual(earlier, [])
      assert.strictEqual(shownSession(before), ended.id)
      assert.notStrictEqual(shownSession(after), ended.id)

      const read = yield* until(f.client.WatchGlobalChatSession({ id: ended.id }))
      const { turns } = applyTranscriptUpdate(emptyTranscript, read)

      assert.deepStrictEqual(turns, before === undefined ? [] : [before])
    }),
)

it.live(
  "refuses to start fresh while it waits on the user, runs a Turn, or has a Queued message",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const refusal = f.client.StartGlobalChatFresh().pipe(
        Effect.flip,
        Effect.map((error) =>
          Predicate.isTagged(error, "StartFreshRefused") ? error.reason : error,
        ),
      )

      yield* sendGlobal(f.client, "Please ask a question")

      const [asking] = yield* globalTurns(f.client, (turns) =>
        turns.some(({ parts }) => parts.some((part) => Predicate.isTagged(part, "Question"))),
      )

      const question = asking?.parts.find((part) => Predicate.isTagged(part, "Question"))
      assert.strictEqual(yield* refusal, "waiting")
      yield* f.client.AnswerGlobalRequest({
        requestId: question?.requestId ?? "",
        answer: AnswerQuestion.make({ answers: [{ chosen: [], text: "Only source files" }] }),
      })
      yield* globalTurns(f.client, settled(1))

      yield* sendGlobal(f.client, "hold:never")
      yield* globalTurns(f.client, holding)
      assert.strictEqual(yield* refusal, "running")

      yield* sendGlobal(f.client, "Next")
      yield* watchGlobal(f.client, ({ queued }) => queued.length === 1)
      yield* f.client.StopGlobalTurn()
      yield* watchGlobal(
        f.client,
        ({ turns, queued }) => queued.length === 1 && turns.every(({ ended }) => ended !== null),
      )
      assert.strictEqual(yield* refusal, "queued")

      assert.deepStrictEqual(yield* f.client.ListEndedGlobalChatSessions(), [])
    }),
)

const decodeSession = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ sessionId: Schema.String })),
)

const decodeSeen = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ turnSeenAt: Schema.NullOr(Schema.String) })),
)

const message = (text: string) => ({ message: text, images: [], context: null })

const holdHost = (entered: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    yield* Deferred.succeed(entered, undefined)
    yield* Deferred.await(release)
  })

const stallableHost = (calls: {
  readonly startTurn: () => Effect.Effect<void>
  readonly stopTurn: () => Effect.Effect<boolean>
  readonly stopThread?: () => Effect.Effect<void>
}) =>
  RpcTest.makeClient(AgentHostRpcs).pipe(
    Effect.provide(
      AgentHostRpcs.toLayer(
        Effect.succeed(
          AgentHostRpcs.of({
            Hello: () => Effect.succeed({ host: "test-host", protocol: HOST_PROTOCOL }),
            ConfigureHarnesses: () => Effect.die("This test does not call ConfigureHarnesses"),
            WatchHarnesses: () => Stream.die("This test does not call WatchHarnesses"),
            RecheckHarness: () => Effect.die("This test does not call RecheckHarness"),
            ListCommands: () => Effect.die("This test does not call ListCommands"),
            StartThread: () => Effect.succeed({ leftOut: null, fresh: false }),
            StartGlobalChat: ({ folder }) =>
              Effect.sync(() => {
                assert.equal(resolve(folder), resolve("glass-home", "global-conversation"))

                return "started" as const
              }),
            StartTurn: () => calls.startTurn(),
            AnswerRequest: () => Effect.die("This test does not call AnswerRequest"),
            Steer: () => Effect.die("This test does not call Steer"),
            StopTurn: () => calls.stopTurn(),
            StopBackgroundTask: () => Effect.die("This test does not call StopBackgroundTask"),
            StopThread: () => calls.stopThread?.() ?? Effect.void,
            GetChanges: () => Effect.die("This test does not call GetChanges"),
            HasUncommittedChanges: () =>
              Effect.die("This test does not call HasUncommittedChanges"),
            CurrentBranch: () => Effect.die("This test does not call CurrentBranch"),
            ReadBranch: () => Effect.die("This test does not call ReadBranch"),
            UseBranch: () => Effect.die("This test does not call UseBranch"),
            SearchFiles: () => Effect.die("This test does not call SearchFiles"),
            ExistingFiles: () => Effect.die("This test does not call ExistingFiles"),
            PlacedFiles: () => Effect.die("This test does not call PlacedFiles"),
            ReadFile: () => Effect.die("This test does not call ReadFile"),
            ReadFilePart: () => Effect.die("This test does not call ReadFilePart"),
            WatchJournal: () => Stream.die("This test does not call WatchJournal"),
            Acknowledge: () => Effect.die("This test does not call Acknowledge"),
            UnacknowledgedTurns: () => Effect.die("This test does not call UnacknowledgedTurns"),
            OfferGlassTools: () => Effect.die("This test does not call OfferGlassTools"),
            WatchToolCalls: () => Stream.die("This test does not call WatchToolCalls"),
            AnswerToolCall: () => Effect.die("This test does not call AnswerToolCall"),
          }),
        ),
      ),
    ),
  )

const openGlobal = <E>(
  client: HostClient,
  scope: Scope.Scope,
  reattached = false,
  database?: Layer.Layer<SqlClient.SqlClient, E>,
) => {
  const host = LocalAgentHost.of({
    client: Effect.succeed(client),
    clientFor: () => Effect.succeed(client),
    unhost: () => Effect.void,
    running: Effect.succeed(Option.some(client)),
    resumeThreads: Effect.succeed(new Set<string>()),
    resume: Effect.succeed({ reattached, carriedOn: new Set<string>() }),
    followReattached: Effect.void,
    lifetimeOf: () => Effect.succeed(Option.some(scope)),
    subscribeStopped: Effect.succeed(Stream.empty),
    harnesses: Stream.die("This test does not watch harnesses"),
    refreshHarness: () => Effect.die("This test does not refresh harnesses"),
  })

  const layer = GlobalChat.layer.pipe(
    Layer.provide(Layer.succeed(LocalAgentHost, host)),
    Layer.provide(
      Layer.succeed(
        McpCredentials,
        McpCredentials.of({
          issue: () => Effect.succeed(Redacted.make("bearer")),
          authenticate: () => Option.none(),
          endpoint: Effect.succeed("http://127.0.0.1:9"),
          listening: () => Effect.void,
          startWith: (_lifetime, _caller, start) =>
            start({ url: "http://127.0.0.1:9", bearer: Redacted.make("bearer") }),
          revoke: () => Effect.void,
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(ServerConfig, {
        port: 0,
        token: Redacted.make("test-launch-token"),
        rendererOrigin: undefined,
        githubApiUrl: "http://127.0.0.1",
        agentHostBundle: "agentHost.mjs",
        gitRemote: "https://github.com",
        dataDirectory: "glass-home",
        homeDirectory: "glass-home",
        logFile: "glass-home/backend.log",
      }),
    ),
    Layer.provide(FileSystem.layerNoop({ makeDirectory: () => Effect.void })),
    Layer.provide(ThreadTurns.layer),
    Layer.provideMerge(Transcripts.layer),
    Layer.provideMerge(Layer.mock(ToDos)({})),
  )

  return database === undefined
    ? layer.pipe(
        Layer.provideMerge(SqliteMigrator.layer({ loader: migrationLoader })),
        Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
      )
    : layer.pipe(Layer.provideMerge(database))
}

const signaledGlobal = (statement: SqlWrite, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const client = yield* stallableHost({
      startTurn: () => Effect.void,
      stopTurn: () => Effect.succeed(false),
    })

    return openGlobal(client, yield* Scope.Scope, false, yield* signaled(statement, reached))
  })

it.effect(
  "stops pi on a host left running at quit, whose Glass tools credential died with it",
  () =>
    Effect.gen(function* () {
      const stopped = yield* Deferred.make<void>()

      const client = yield* stallableHost({
        startTurn: () => Effect.void,
        stopTurn: () => Effect.succeed(false),
        stopThread: () => Deferred.succeed(stopped, undefined).pipe(Effect.asVoid),
      })

      yield* Effect.gen(function* () {
        yield* GlobalChat
        assert.isTrue(yield* Deferred.isDone(stopped))
      }).pipe(Effect.provide(openGlobal(client, yield* Scope.Scope, true)))
    }),
)

it.effect("lets Start fresh and mark-seen finish once a stalled StopTurn times out", () =>
  Effect.gen(function* () {
    const { watched, deadlineSet } = yield* watchDeadlines(Duration.toMillis(HOST_CONTROL_DEADLINE))
    const started = yield* Deferred.make<void>()
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const client = yield* stallableHost({
      startTurn: () => Deferred.succeed(started, undefined).pipe(Effect.asVoid),
      stopTurn: () => holdHost(entered, release).pipe(Effect.as(false)),
    })

    const layer = openGlobal(client, yield* Scope.Scope)

    yield* Effect.gen(function* () {
      const global = yield* GlobalChat
      const transcripts = yield* Transcripts
      const sql = yield* SqlClient.SqlClient

      yield* Effect.forkChild(global.send({ ...message("Hello"), messageId: randomUUID() }))
      yield* Deferred.await(started)

      const [session] =
        yield* sql`SELECT id AS sessionId FROM global_chat_session WHERE ended_at IS NULL`.pipe(
          Effect.flatMap(decodeSession),
          Effect.orDie,
        )

      assert.isDefined(session)

      const stopping = yield* Effect.forkChild(global.stop)
      yield* Deferred.await(entered)
      yield* deadlineSet
      assert.isUndefined(stopping.pollUnsafe())

      const seenAt = yield* DateTime.now
      const fresh = yield* Effect.forkChild(global.startFresh, { startImmediately: true })
      const seen = yield* Effect.forkChild(global.markSeen(seenAt), { startImmediately: true })
      assert.isUndefined(fresh.pollUnsafe())
      assert.isUndefined(seen.pollUnsafe())

      const [unseen] =
        yield* sql`SELECT turn_seen_at AS turnSeenAt FROM global_chat_session WHERE ended_at IS NULL`.pipe(
          Effect.flatMap(decodeSeen),
          Effect.orDie,
        )

      assert.equal(unseen?.turnSeenAt, null)

      yield* TestClock.adjust(HOST_CONTROL_DEADLINE)
      assert.isDefined(fresh.pollUnsafe())
      assert.isDefined(seen.pollUnsafe())
      yield* Fiber.join(stopping)
      yield* Fiber.join(fresh)
      yield* Fiber.join(seen)

      const { turns } = yield* transcripts.read(session.sessionId)
      assert.deepStrictEqual(turns[0]?.ended?.ending, TurnStopped.make({}))
    }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, watched))
  }),
)

it.effect(
  "refuses Start fresh while StartTurn is stalled, then starts once that Turn has failed",
  () =>
    Effect.gen(function* () {
      const { watched, deadlineSet } = yield* watchDeadlines(
        Duration.toMillis(HOST_CONTROL_DEADLINE),
      )

      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()

      const client = yield* stallableHost({
        startTurn: () => holdHost(entered, release),
        stopTurn: () => Effect.succeed(false),
      })

      const layer = openGlobal(client, yield* Scope.Scope)

      yield* Effect.gen(function* () {
        const global = yield* GlobalChat
        const transcripts = yield* Transcripts
        const sql = yield* SqlClient.SqlClient

        const sending = yield* Effect.forkChild(
          global.send({ ...message("Hello"), messageId: randomUUID() }),
        )

        yield* Deferred.await(entered)
        yield* deadlineSet

        const refused = yield* global.startFresh.pipe(
          Effect.flip,
          Effect.map((error) =>
            Predicate.isTagged(error, "StartFreshRefused") ? error.reason : error,
          ),
        )

        assert.strictEqual(refused, "running")
        yield* global.markSeen(yield* DateTime.now)
        assert.equal(yield* Fiber.join(sending), undefined)

        yield* TestClock.adjust(HOST_CONTROL_DEADLINE)

        const [session] =
          yield* sql`SELECT id AS sessionId FROM global_chat_session WHERE ended_at IS NULL`.pipe(
            Effect.flatMap(decodeSession),
            Effect.orDie,
          )

        assert.isDefined(session)

        const { turns } = yield* transcripts.read(session.sessionId)
        assert.deepStrictEqual(
          turns[0]?.ended?.ending,
          TurnFailed.make({ reason: HOST_DIDNT_ANSWER }),
        )

        yield* global.startFresh

        const [next] =
          yield* sql`SELECT id AS sessionId FROM global_chat_session WHERE ended_at IS NULL`.pipe(
            Effect.flatMap(decodeSession),
            Effect.orDie,
          )

        assert.isDefined(next)
        assert.notStrictEqual(next.sessionId, session.sessionId)
      }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, watched))
    }),
)

it.effect("finishes Start fresh, mark-seen, and Stop when StopThread never answers", () =>
  Effect.gen(function* () {
    const { watched, deadlineSet } = yield* watchDeadlines(30_000)
    const started = yield* Deferred.make<void>()
    const startRelease = yield* Deferred.make<void>()
    const stopEntered = yield* Deferred.make<void>()
    const stopRelease = yield* Deferred.make<void>()

    const client = yield* stallableHost({
      startTurn: () => holdHost(started, startRelease),
      stopTurn: () => Effect.succeed(false),
      stopThread: () => holdHost(stopEntered, stopRelease),
    })

    const layer = openGlobal(client, yield* Scope.Scope)

    yield* Effect.gen(function* () {
      const global = yield* GlobalChat
      const sql = yield* SqlClient.SqlClient

      const sending = yield* Effect.forkChild(
        global.send({ ...message("Hello"), messageId: randomUUID() }),
      )

      yield* Deferred.await(started)
      yield* deadlineSet
      yield* TestClock.adjust(Duration.millis(30_000))
      yield* Fiber.join(sending)

      const fresh = yield* Effect.forkChild(global.startFresh, { startImmediately: true })
      yield* Deferred.await(stopEntered)
      yield* deadlineSet

      const seenAt = yield* DateTime.now
      const seen = yield* Effect.forkChild(global.markSeen(seenAt), { startImmediately: true })
      const stopping = yield* Effect.forkChild(global.stop, { startImmediately: true })
      assert.isUndefined(fresh.pollUnsafe())
      assert.isUndefined(seen.pollUnsafe())
      assert.isUndefined(stopping.pollUnsafe())

      const [unseen] =
        yield* sql`SELECT turn_seen_at AS turnSeenAt FROM global_chat_session WHERE ended_at IS NULL`.pipe(
          Effect.flatMap(decodeSeen),
          Effect.orDie,
        )

      assert.equal(unseen?.turnSeenAt, null)

      yield* TestClock.adjust(Duration.millis(29_999))
      assert.isUndefined(fresh.pollUnsafe())
      assert.isUndefined(seen.pollUnsafe())
      assert.isUndefined(stopping.pollUnsafe())

      yield* TestClock.adjust(Duration.millis(1))
      assert.isDefined(fresh.pollUnsafe())
      assert.isDefined(seen.pollUnsafe())
      assert.isDefined(stopping.pollUnsafe())
      yield* Fiber.join(fresh)
      yield* Fiber.join(seen)
      yield* Fiber.join(stopping)
    }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, watched))
  }),
)

it.effect("lands the model when interrupted after the update", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const layer = yield* signaledGlobal("UPDATE global_chat", reached)
    const choice = { model: "opus", effort: "high" }

    yield* Effect.gen(function* () {
      const global = yield* GlobalChat
      const sql = yield* SqlClient.SqlClient

      assert.isFalse(yield* Deferred.isDone(reached))

      const exit = yield* interruptedAt(global.changeModel(choice), reached)

      assert.isTrue(Exit.hasInterrupts(exit))
      assert.deepStrictEqual(yield* global.model, choice)

      const next = { model: "sonnet", effort: null }

      yield* global.changeModel(next)
      assert.deepStrictEqual(yield* global.model, next)
      assert.deepStrictEqual(
        yield* sql<{ readonly model: string | null; readonly effort: string | null }>`
          SELECT model, effort FROM global_chat
        `,
        [next],
      )
    }).pipe(Effect.provide(layer))
  }),
)

it.effect("lands the new Session when interrupted after the commit", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const layer = yield* signaledGlobal("UPDATE global_chat_session", reached)

    yield* Effect.gen(function* () {
      const global = yield* GlobalChat
      const sql = yield* SqlClient.SqlClient

      const open = sql<{ readonly id: string }>`
        SELECT id FROM global_chat_session WHERE ended_at IS NULL
      `

      assert.isFalse(yield* Deferred.isDone(reached))

      const [before] = yield* open

      assert.isDefined(before)

      const exit = yield* interruptedAt(global.startFresh, reached)

      assert.isTrue(Exit.hasInterrupts(exit))

      const [current] = yield* open

      assert.isDefined(current)
      assert.notStrictEqual(current.id, before.id)

      yield* global.startFresh

      const openSessions = yield* open

      const ended = yield* sql<{ readonly id: string }>`
        SELECT id FROM global_chat_session WHERE ended_at IS NOT NULL ORDER BY started_at
      `

      assert.equal(openSessions.length, 1)
      assert.deepStrictEqual(
        ended.map(({ id }) => id),
        [before.id, current.id],
      )
    }).pipe(Effect.provide(layer))
  }),
)
