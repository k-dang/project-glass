import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import {
  ThreadError,
  LoggedEvent,
  ThreadFinishedEvent,
  ThreadSubject,
  TurnDone,
  TurnEnded,
  PartSet,
  TextPart,
  TurnFailed,
  TurnStopped,
  Update,
} from "@glass/contracts"
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  identity,
  Layer,
  Option,
  Schema,
  Scope,
  Stream,
} from "effect"
import { RpcClientError } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { eventually } from "../test/eventually"
import { until } from "../test/until"
import { withWatchedClock } from "../test/deadlines"
import { type ClaimedThread, type Served, type ThreadHost, ThreadTurns } from "./ThreadTurns"
import { HOST_CONTROL_DEADLINE, HOST_DIDNT_ANSWER } from "./hostControl"
import { migrationLoader } from "./Migrations"
import { ToDos } from "./ToDos"
import { displacedReason } from "./turnState"
import { Transcripts } from "./Transcripts"
import { wideEvents } from "./wideEvents"
import { HostThreadError, notRunning } from "./agentHost/protocol"

type StopRequest = Parameters<ThreadHost["StopTurn"]>[0]

interface Script {
  readonly startTurn?: (turnId: string) => Effect.Effect<void, HostThreadError>
  readonly stopTurn?: (request: StopRequest) => Effect.Effect<boolean, ThreadError>
  readonly steer?: () => Effect.Effect<void, HostThreadError | RpcClientError.RpcClientError>
  readonly running?: boolean
  readonly started?: Deferred.Deferred<void>
}

class OpenTurn {
  id: string | null = null
}

const unused = (method: string) => () => Effect.die(`This test does not call ${method}`)

const hostThatStarts = (
  record: (turnId: string) => Effect.Effect<void, HostThreadError | RpcClientError.RpcClientError>,
): ThreadHost => ({
  StartThread: unused("StartThread"),
  StartGlobalChat: unused("StartGlobalChat"),
  StartTurn: ({ turnId }) => record(turnId),
  AnswerRequest: unused("AnswerRequest"),
  Steer: unused("Steer"),
  StopTurn: () => Effect.succeed(false),
  StopBackgroundTask: unused("StopBackgroundTask"),
})

const scriptedHost = (
  script: Script,
  dispatched: Array<{ threadId: string; turnId: string }>,
): ThreadHost => ({
  StartThread: unused("StartThread"),
  StartGlobalChat: unused("StartGlobalChat"),
  StartTurn: ({ threadId, turnId }) =>
    (script.startTurn?.(turnId) ?? Effect.void).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          dispatched.push({ threadId, turnId })
        }).pipe(
          Effect.andThen(
            script.started === undefined
              ? Effect.void
              : Deferred.succeed(script.started, undefined),
          ),
        ),
      ),
    ),
  AnswerRequest: unused("AnswerRequest"),
  Steer: () => (script.steer ?? unused("Steer"))(),
  StopTurn: (request) => (script.stopTurn?.(request) ?? Effect.succeed(false)).pipe(Effect.orDie),
  StopBackgroundTask: unused("StopBackgroundTask"),
})

const layer = ThreadTurns.layer.pipe(
  Layer.provideMerge(Transcripts.layer),
  Layer.provideMerge(Layer.mock(ToDos)({})),
  Layer.provideMerge(SqliteMigrator.layer({ loader: migrationLoader })),
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
)

const UnitLine = Schema.Struct({ event: Schema.String, delivery: Schema.optional(Schema.String) })

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(UnitLine))

const sent = (message: string) => ({ message, images: [], context: null })

const retriedUpdate = Update.make({
  subscriptions: [
    {
      subscriptionId: "started",
      subject: ThreadSubject.make({ threadId: "started" }),
      note: "Build it",
      events: [
        new LoggedEvent({
          id: 1,
          source: "glass",
          occurredAt: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
          event: ThreadFinishedEvent.make({
            threadId: "started",
            name: "Started",
            endedAt: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
          }),
        }),
      ],
    },
  ],
})

const retriedTurn = {
  message: "",
  images: [],
  feedback: [],
  context: retriedUpdate,
  redelivers: true,
}

const redeliveredOnRestart = Effect.gen(function* () {
  const transcripts = yield* Transcripts
  const started = yield* transcripts.subscribeStarted

  yield* transcripts.advanceThreads(["agent-1"], { type: "glassRestarted" })

  return yield* until(started)
}).pipe(Effect.scoped)

const harness = (
  ensureStarted: ClaimedThread["ensureStarted"],
  startTurn: (
    turnId: string,
  ) => Effect.Effect<void, HostThreadError | RpcClientError.RpcClientError> = () => Effect.void,
  restarted: Served["restarted"] = Effect.succeed({ kept: [], gone: ["agent-1"] }),
) =>
  Effect.gen(function* () {
    const turns = yield* ThreadTurns
    const transcripts = yield* Transcripts
    const dispatched: Array<string> = []
    const deliveries: Array<string | undefined> = []

    const client = hostThatStarts((turnId) =>
      startTurn(turnId).pipe(Effect.tap(() => Effect.sync(() => dispatched.push(turnId)))),
    )

    const thread: ClaimedThread = {
      id: "agent-1",
      withDelivery: identity,
      ensureStarted,
      settings: { model: null, effort: null, permissionMode: null },
      mandate: Effect.succeed(null),
      runningBeside: () => Effect.succeed(null),
      setUp: () => Effect.succeed(null),
      prepareHost: Effect.succeed(client),
      connectedHost: Effect.succeedNone,
    }

    yield* turns
      .serve({
        claim: () => Effect.succeed(Option.some(thread)),
        lost: Stream.empty,
        restarted,
      })
      .pipe(
        Effect.provide(
          wideEvents("backend", (line) => {
            const { event, delivery } = decodeLine(line)

            if (event === "ThreadTurns.deliver") deliveries.push(delivery)
          }),
        ),
      )

    const delivered = (count: number) =>
      eventually(Effect.sync(() => assert.lengthOf(deliveries, count))).pipe(Effect.as(deliveries))

    const transcript = transcripts.read("agent-1")

    return { turns, thread, dispatched, transcript, delivered }
  })

const scripted = (scripts: { readonly [id: string]: Script }) =>
  Effect.gen(function* () {
    const turns = yield* ThreadTurns
    const transcripts = yield* Transcripts
    const dispatched: Array<{ threadId: string; turnId: string }> = []
    const threads = new Map<string, ClaimedThread>()

    for (const [id, script] of Object.entries(scripts)) {
      const client = scriptedHost(script, dispatched)

      threads.set(id, {
        id,
        withDelivery: identity,
        ensureStarted: () => Effect.void,
        settings: { model: null, effort: null, permissionMode: null },
        mandate: Effect.succeed(null),
        runningBeside: () => Effect.succeed(null),
        setUp: () => Effect.succeed(null),
        prepareHost: Effect.succeed(client),
        connectedHost: script.running ? Effect.succeed(Option.some(client)) : Effect.succeedNone,
      })
    }

    yield* turns
      .serve({
        claim: (id) =>
          Effect.sync(() => {
            const thread = threads.get(id)

            return thread === undefined ? Option.none() : Option.some(thread)
          }),
        lost: Stream.empty,
        restarted: Effect.succeed({ kept: [], gone: Object.keys(scripts) }),
      })
      .pipe(
        Effect.provide(
          wideEvents("backend", (line) => {
            decodeLine(line)
          }),
        ),
      )

    const started = (threadId: string) => dispatched.filter((call) => call.threadId === threadId)

    return { turns, transcripts, threads, started }
  })

const stopRunningTurn = (
  threadId: string,
  running: OpenTurn,
  request: StopRequest,
  transcripts: Transcripts["Service"],
) =>
  Effect.gen(function* () {
    if (running.id === null || request.turnId !== running.id) return false

    const turnId = running.id
    running.id = null

    yield* transcripts.save(threadId, [
      TurnEnded.make({
        turnId,
        ended: { at: yield* DateTime.now, ending: TurnStopped.make({}) },
      }),
    ])

    return false
  })

const hold = (entered: Deferred.Deferred<void>, release: Deferred.Deferred<void>) => () =>
  Effect.gen(function* () {
    yield* Deferred.succeed(entered, undefined)
    yield* Deferred.await(release)
  })

it.live("delivers a Turn that starts while Glass resumes its agent hosts", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    const h = yield* harness(
      () => Effect.void,
      undefined,
      transcripts
        .startOrQueue("agent-1", sent("Build it"))
        .pipe(Effect.orDie, Effect.as({ kept: ["agent-1"], gone: [] })),
    )

    assert.deepStrictEqual(yield* h.delivered(1), ["dispatched"])
    assert.isNull((yield* h.transcript).turns[0]?.ended)
  }).pipe(Effect.provide(layer)),
)

it.live("fails a Turn whose harness won't start, then starts the next queued message", () =>
  Effect.gen(function* () {
    let starts = 0

    const h = yield* harness(() =>
      ++starts === 1 ? Effect.fail(new ThreadError({ message: "No such folder" })) : Effect.void,
    )

    yield* h.turns.send("agent-1", sent("First"))
    yield* h.turns.send("agent-1", sent("Second"))

    assert.deepStrictEqual(yield* h.delivered(2), ["failed", "dispatched"])
    assert.lengthOf(h.dispatched, 1)

    const { turns } = yield* h.transcript
    assert.deepStrictEqual(turns[0]?.ended?.ending, TurnFailed.make({ reason: "No such folder" }))
    assert.equal(turns[1]?.id, h.dispatched[0])
  }).pipe(Effect.provide(layer)),
)

it.live("marks a Turn the busy agent refused as undelivered", () =>
  Effect.gen(function* () {
    const h = yield* harness(
      () => Effect.void,
      () => Effect.fail(new HostThreadError({ message: "Still working", agentBusy: true })),
    )

    yield* h.turns.send("agent-1", sent("Build it"))

    assert.deepStrictEqual(yield* h.delivered(1), ["failed"])
    assert.deepStrictEqual(
      (yield* h.transcript).turns[0]?.ended?.ending,
      TurnFailed.make({ reason: displacedReason, undelivered: true }),
    )
  }).pipe(Effect.provide(layer)),
)

it.live(
  "redelivers the same saved Turn that retries delivery before advancing Queued messages, and leaves a completed one alone",
  () =>
    Effect.gen(function* () {
      const transcripts = yield* Transcripts

      let savedId = ""

      yield* transcripts.startIfIdle("agent-1", retriedTurn, (turnId) =>
        Effect.sync(() => {
          savedId = turnId
        }),
      )
      yield* transcripts.startOrQueue("agent-1", sent("After"))
      const firstScope = yield* Scope.make()
      const first = yield* harness(() => Effect.void).pipe(Scope.provide(firstScope))

      assert.deepStrictEqual(yield* first.delivered(1), ["dispatched"])
      assert.deepStrictEqual(first.dispatched, [savedId])

      yield* transcripts.save("agent-1", [
        TurnEnded.make({
          turnId: savedId,
          ended: { at: yield* DateTime.now, ending: TurnDone.make({}) },
        }),
      ])
      yield* first.delivered(2)
      yield* Scope.close(firstScope, Exit.void)

      const second = yield* harness(() => Effect.void)
      const { turns } = yield* second.transcript

      assert.lengthOf(turns, 2)
      assert.equal(turns[0]?.id, savedId)
      assert.deepStrictEqual(turns[0]?.ended?.ending, TurnDone.make({}))
      assert.deepStrictEqual(second.dispatched, [])
    }).pipe(Effect.provide(layer)),
)

it.live(
  "keeps a Turn that retries delivery pending after the host refuses it, then retries the same Turn on restart",
  () =>
    Effect.gen(function* () {
      const transcripts = yield* Transcripts
      yield* transcripts.startIfIdle("agent-1", retriedTurn, () => Effect.void)
      const savedId = yield* transcripts.runningTurn("agent-1")
      yield* transcripts.startOrQueue("agent-1", sent("After"))
      const firstScope = yield* Scope.make()

      const reason =
        "Couldn't recover what pi was sent before Glass restarted. Restart Glass to try again."

      const first = yield* harness(
        () => Effect.void,
        () => Effect.fail(new HostThreadError({ message: reason })),
      ).pipe(Scope.provide(firstScope))

      assert.deepStrictEqual(yield* first.delivered(1), ["pending"])
      const waiting = yield* first.transcript
      assert.equal(waiting.turns[0]?.ended, null)
      assert.equal(waiting.status, reason)
      assert.lengthOf(waiting.queued, 1)
      yield* transcripts.advanceThreads(["agent-1"], { type: "notOnHost" })
      assert.equal((yield* first.transcript).turns[0]?.ended, null)
      yield* Scope.close(firstScope, Exit.void)

      const second = yield* harness(() => Effect.void)
      assert.deepStrictEqual(yield* second.delivered(1), ["dispatched"])
      assert.deepStrictEqual(second.dispatched, [savedId])
      const recovered = yield* second.transcript
      assert.lengthOf(recovered.turns, 1)
      assert.equal(recovered.turns[0]?.id, savedId)
    }).pipe(Effect.provide(layer)),
)

it.live("ignores a hand-over's late refusal once its Turn was delivered again", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    let calls = 0

    const h = yield* harness(
      () => Effect.void,
      () =>
        ++calls === 1
          ? Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(Effect.fail(new HostThreadError({ message: "pi refused the Turn" }))),
            )
          : Effect.void,
    )

    yield* transcripts.startIfIdle("agent-1", retriedTurn, () => Effect.void)
    yield* Deferred.await(entered)
    yield* transcripts.advanceThreads(["agent-1"], { type: "notOnHost" })
    assert.deepStrictEqual(yield* h.delivered(1), ["dispatched"])

    yield* Deferred.succeed(release, undefined)

    assert.deepStrictEqual(yield* h.delivered(2), ["dispatched", "superseded"])
    assert.isNull((yield* h.transcript).status)
  }).pipe(Effect.provide(layer)),
)

it.live("clears a lost hand-over's failure when its Turn is delivered again", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    let calls = 0

    const lost = new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1001, closeReason: "The host went away" }),
    })

    const h = yield* harness(
      () => Effect.void,
      () => (++calls === 1 ? Effect.fail(lost) : Effect.void),
    )

    yield* transcripts.startIfIdle("agent-1", retriedTurn, () => Effect.void)
    assert.deepStrictEqual(yield* h.delivered(1), ["pending"])
    assert.isNotNull((yield* h.transcript).status)

    yield* transcripts.advanceThreads(["agent-1"], { type: "notOnHost" })

    assert.deepStrictEqual(yield* h.delivered(2), ["pending", "dispatched"])
    assert.isNull((yield* h.transcript).status)
  }).pipe(Effect.provide(layer)),
)

it.live("fails a Turn whose hand-over never left Glass, rather than cutting it off", () =>
  Effect.gen(function* () {
    const unsent = new RpcClientError.RpcClientError({
      reason: new Socket.SocketOpenError({ kind: "Unknown", cause: "The connection closed" }),
    })

    const h = yield* harness(
      () => Effect.void,
      () => Effect.fail(unsent),
    )

    yield* h.turns.send("agent-1", sent("Build it"))

    assert.deepStrictEqual(yield* h.delivered(1), ["failed"])
    assert.deepStrictEqual(
      (yield* h.transcript).turns[0]?.ended?.ending,
      TurnFailed.make({ reason: "Glass lost the process that runs Threads. Try again." }),
    )
  }).pipe(Effect.provide(layer)),
)

const acceptsWhileStartIsHeld = (otherId: string) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const otherStarted = yield* Deferred.make<void>()
    const heldStarted = yield* Deferred.make<void>()

    const desk = yield* scripted({
      "agent-a": { startTurn: hold(entered, release), started: heldStarted },
      [otherId]: { started: otherStarted },
    })

    const held = yield* Effect.forkChild(desk.turns.send("agent-a", sent("Hold the host")))
    yield* Deferred.await(entered)
    const other = yield* Effect.forkChild(desk.turns.send(otherId, sent("Hello from elsewhere")))
    yield* Deferred.await(otherStarted)
    assert.equal(yield* Fiber.join(other), "started")
    assert.lengthOf(desk.started("agent-a"), 0)
    yield* Deferred.succeed(release, undefined)
    yield* Deferred.await(heldStarted)
    assert.lengthOf(desk.started("agent-a"), 1)
    assert.equal(yield* Fiber.join(held), "started")
  }).pipe(Effect.provide(layer))

it.live("accepts and dispatches another Thread's message while StartTurn is still unanswered", () =>
  acceptsWhileStartIsHeld("agent-b"),
)

it.live("accepts and dispatches another Thread's message while StopTurn is still unanswered", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const otherStarted = yield* Deferred.make<void>()
    const heldStarted = yield* Deferred.make<void>()

    const desk = yield* scripted({
      "agent-a": {
        running: true,
        started: heldStarted,
        stopTurn: () => hold(entered, release)().pipe(Effect.as(false)),
      },
      "agent-b": { started: otherStarted },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    assert.equal(yield* desk.turns.send("agent-a", sent("Working")), "started")
    yield* Deferred.await(heldStarted)

    const stopping = yield* Effect.forkChild(desk.turns.stop(thread))
    yield* Deferred.await(entered)

    const other = yield* Effect.forkChild(desk.turns.send("agent-b", sent("Hello from B")))
    yield* Deferred.await(otherStarted)
    assert.equal(yield* Fiber.join(other), "started")
    assert.lengthOf(desk.started("agent-b"), 1)
    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(stopping)
  }).pipe(Effect.provide(layer)),
)

const failedToAnswer = TurnFailed.make({ reason: HOST_DIDNT_ANSWER })

it.effect(
  "accepts the next message after StartTurn times out, once the stalled Turn has failed",
  () =>
    withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        const secondAccepted = yield* Deferred.make<void>()
        const transcripts = yield* Transcripts
        let calls = 0

        const desk = yield* scripted({
          "agent-a": {
            startTurn: () =>
              Effect.gen(function* () {
                calls += 1

                if (calls === 1) {
                  yield* hold(entered, release)()

                  return
                }

                const { turns } = yield* transcripts.read("agent-a").pipe(Effect.orDie)
                assert.deepStrictEqual(turns[0]?.ended?.ending, failedToAnswer)
                yield* Deferred.succeed(secondAccepted, undefined)
              }),
          },
        })

        const first = yield* Effect.forkChild(desk.turns.send("agent-a", sent("First")))
        yield* Deferred.await(entered)
        yield* deadlineSet
        assert.equal(yield* Fiber.join(first), "started")

        const second = yield* Effect.forkChild(desk.turns.send("agent-a", sent("Second")), {
          startImmediately: true,
        })

        assert.equal(yield* Fiber.join(second), "queued")
        yield* TestClock.adjust(HOST_CONTROL_DEADLINE)
        yield* Deferred.await(secondAccepted)

        const { turns } = yield* desk.transcripts.read("agent-a")
        assert.deepStrictEqual(
          turns.map(({ message, ended }) => ({ message, ending: ended?.ending ?? null })),
          [
            { message: "First", ending: failedToAnswer },
            { message: "Second", ending: null },
          ],
        )
        assert.deepStrictEqual(
          desk.started("agent-a").map(({ turnId }) => turnId),
          [turns[1]?.id],
        )
      }),
    ).pipe(Effect.provide(layer)),
)

it.effect("stops a Turn when StopTurn never answers, then accepts the next message", () =>
  withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const nextAccepted = yield* Deferred.make<void>()
      const handedOver = yield* Deferred.make<void>()
      const transcripts = yield* Transcripts

      const desk = yield* scripted({
        "agent-a": {
          running: true,
          started: handedOver,
          startTurn: () =>
            Effect.gen(function* () {
              const { turns } = yield* transcripts.read("agent-a").pipe(Effect.orDie)
              const latest = turns.at(-1)

              if (latest?.ended !== null || turns.length < 2) return

              assert.deepStrictEqual(turns[0]?.ended?.ending, TurnStopped.make({}))
              yield* Deferred.succeed(nextAccepted, undefined)
            }),
          stopTurn: () => hold(entered, release)().pipe(Effect.as(false)),
        },
      })

      const thread = desk.threads.get("agent-a")
      assert.isDefined(thread)

      assert.equal(yield* desk.turns.send("agent-a", sent("Working")), "started")
      yield* Deferred.await(handedOver)
      const stopping = yield* Effect.forkChild(desk.turns.stop(thread))
      yield* Deferred.await(entered)
      yield* deadlineSet
      assert.isUndefined(stopping.pollUnsafe())

      yield* TestClock.adjust(HOST_CONTROL_DEADLINE)
      yield* Fiber.join(stopping)

      const next = yield* desk.turns.send("agent-a", sent("After"))
      assert.equal(next, "started")
      yield* Deferred.await(nextAccepted)

      const { turns } = yield* desk.transcripts.read("agent-a")
      assert.deepStrictEqual(turns[0]?.ended?.ending, TurnStopped.make({}))
      assert.equal(turns[1]?.message, "After")
      assert.equal(turns[1]?.ended, null)
    }),
  ).pipe(Effect.provide(layer)),
)

it.effect("leaves a Turn that retries delivery pending when StartTurn never answers", () =>
  withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const transcripts = yield* Transcripts

      const desk = yield* scripted({
        "agent-1": {
          running: true,
          startTurn: hold(entered, release),
          stopTurn: () => Effect.succeed(true),
        },
      })

      yield* desk.turns.whenIdle("agent-1", (start) => start(retriedTurn, () => Effect.void))
      yield* Deferred.await(entered)
      yield* deadlineSet

      const followed = yield* Effect.forkChild(desk.turns.whenIdle("agent-1", () => Effect.void))
      yield* TestClock.adjust(Duration.millis(30_000))
      yield* Fiber.join(followed)

      const open = yield* desk.transcripts.read("agent-1")
      const update = open.turns[0]
      assert.isDefined(update)

      yield* transcripts.save("agent-1", [
        TurnEnded.make({
          turnId: update.id,
          ended: { at: yield* DateTime.now, ending: TurnStopped.make({}) },
        }),
      ])

      const waiting = yield* desk.transcripts.read("agent-1")
      assert.equal(waiting.turns[0]?.ended, null)
      assert.equal(waiting.status, HOST_DIDNT_ANSWER)
      assert.equal(waiting.turns[0]?.context?._tag, "Update")

      const redelivered = yield* redeliveredOnRestart
      assert.equal(redelivered.turnId, update.id)
    }),
  ).pipe(Effect.provide(layer)),
)

const reportStopped = (threadId: string, turnId: string) =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    yield* transcripts.save(threadId, [
      TurnEnded.make({
        turnId,
        ended: { at: yield* DateTime.now, ending: TurnStopped.make({}) },
      }),
    ])
  })

const database = Layer.provideMerge(
  SqliteMigrator.layer({ loader: migrationLoader }),
  SqliteClient.layer({ filename: ":memory:" }),
)

const glassRun = ThreadTurns.layer.pipe(
  Layer.provideMerge(Transcripts.layer),
  Layer.provideMerge(Layer.mock(ToDos)({})),
)

const stopRetriedTurn = Effect.gen(function* () {
  const begun = yield* Deferred.make<void>()

  const desk = yield* scripted({
    "agent-1": {
      running: true,
      startTurn: () => Deferred.succeed(begun, undefined).pipe(Effect.asVoid),
      stopTurn: () => Effect.succeed(true),
    },
  })

  const thread = desk.threads.get("agent-1")
  assert.isDefined(thread)

  yield* desk.turns.whenIdle("agent-1", (start) => start(retriedTurn, () => Effect.void))
  yield* Deferred.await(begun)
  yield* desk.turns.stop(thread)

  const turn = (yield* desk.transcripts.read("agent-1")).turns[0]
  assert.isDefined(turn)
  assert.equal(turn.ended, null)

  return turn.id
})

it.effect(
  "ends a Turn that retries delivery when Glass restarts after the user stops it and before the host's Stopped is saved",
  () =>
    Effect.gen(function* () {
      const turnId = yield* stopRetriedTurn.pipe(Effect.provide(glassRun))

      yield* Effect.gen(function* () {
        const transcripts = yield* Transcripts

        yield* reportStopped("agent-1", turnId)

        const stopped = yield* transcripts.read("agent-1")
        assert.deepStrictEqual(stopped.turns[0]?.ended?.ending, TurnStopped.make({}))
      }).pipe(Effect.provide(glassRun))
    }).pipe(Effect.provide(database)),
)

it.effect("fails a timed-out Turn before a waiting Stop can end it as Stopped", () =>
  withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      let stopRan = false
      let askStop: Effect.Effect<void> = Effect.void

      const desk = yield* scripted({
        "agent-a": {
          running: true,
          startTurn: () => hold(entered, release)().pipe(Effect.onInterrupt(() => askStop)),
          stopTurn: () => Effect.succeed(false),
        },
      })

      const thread = desk.threads.get("agent-a")
      assert.isDefined(thread)

      askStop = Effect.forkDetach(
        desk.turns.stop(thread).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              stopRan = true
            }),
          ),
        ),
        { startImmediately: false },
      ).pipe(Effect.asVoid)

      yield* Effect.forkChild(desk.turns.send("agent-a", sent("Build it")))
      yield* Deferred.await(entered)
      yield* deadlineSet
      yield* TestClock.adjust(Duration.millis(30_000))

      assert.isTrue(stopRan)

      const { turns } = yield* desk.transcripts.read("agent-a")
      assert.deepStrictEqual(turns[0]?.ended?.ending, failedToAnswer)
    }),
  ).pipe(Effect.provide(layer)),
)

it.effect("tells the host to stop when StartTurn times out so the next message can start", () =>
  withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const outcome = yield* Deferred.make<"accepted" | "working">()
      let stopped = false
      let calls = 0

      const desk = yield* scripted({
        "agent-a": {
          running: true,
          startTurn: () =>
            Effect.gen(function* () {
              calls += 1

              if (calls === 1) {
                yield* hold(entered, release)()

                return
              }

              yield* Deferred.succeed(outcome, stopped ? "accepted" : "working")

              if (!stopped)
                yield* new HostThreadError({
                  message: "The Thread is still working on a Turn.",
                })
            }),
          stopTurn: () =>
            Effect.sync(() => {
              stopped = true
            }).pipe(Effect.as(false)),
        },
      })

      yield* Effect.forkChild(desk.turns.send("agent-a", sent("First")))
      yield* Deferred.await(entered)
      yield* deadlineSet
      yield* TestClock.adjust(HOST_CONTROL_DEADLINE)

      const second = yield* Effect.forkChild(desk.turns.send("agent-a", sent("Second")))
      assert.equal(yield* Deferred.await(outcome), "accepted")
      assert.equal(yield* Fiber.join(second), "started")
    }),
  ).pipe(Effect.provide(layer)),
)

it.effect("drops a late reply on a Turn the host never accepted", () =>
  withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()

      const desk = yield* scripted({
        "agent-a": { startTurn: hold(entered, release) },
      })

      yield* Effect.forkChild(desk.turns.send("agent-a", sent("First")))
      yield* Deferred.await(entered)
      yield* deadlineSet
      yield* TestClock.adjust(HOST_CONTROL_DEADLINE)

      const { turns } = yield* desk.transcripts.read("agent-a")
      const first = turns[0]
      assert.isDefined(first)

      yield* desk.transcripts.save("agent-a", [
        PartSet.make({
          turnId: first.id,
          index: 0,
          part: TextPart.make({ text: "late reply" }),
        }),
      ])

      const after = yield* desk.transcripts.read("agent-a")
      assert.deepStrictEqual(after.turns[0]?.parts, [])
    }),
  ).pipe(Effect.provide(layer)),
)

it.effect("does not stop the next Turn when an earlier StartTurn answers late", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const gate = yield* Deferred.make<void>()
    const secondBegun = yield* Deferred.make<void>()
    const cleaned = yield* Deferred.make<void>()
    const running = new OpenTurn()
    const transcripts = yield* Transcripts
    let calls = 0
    let stops = 0

    const desk = yield* scripted({
      "agent-a": {
        running: true,
        startTurn: (turnId) =>
          Effect.gen(function* () {
            calls += 1

            if (calls === 1) {
              yield* Deferred.succeed(entered, undefined)
              yield* Deferred.await(gate)

              if (running.id !== null)
                yield* new HostThreadError({
                  message: "The Thread is still working on a Turn.",
                })
            }

            running.id = turnId
            yield* Deferred.succeed(secondBegun, undefined)
          }),
        stopTurn: (request) =>
          Effect.gen(function* () {
            const left = yield* stopRunningTurn("agent-a", running, request, transcripts)
            stops += 1

            if (stops === 2) yield* Deferred.succeed(cleaned, undefined)

            return left
          }),
      },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    yield* Effect.forkChild(desk.turns.send("agent-a", sent("First")))
    yield* Deferred.await(entered)
    yield* desk.turns.stop(thread)
    yield* desk.turns.send("agent-a", sent("Second"))
    yield* Deferred.await(secondBegun)
    yield* Deferred.succeed(gate, undefined)
    yield* Deferred.await(cleaned)

    const { turns } = yield* desk.transcripts.read("agent-a")
    assert.deepStrictEqual(
      turns.map(({ message, ended }) => ({ message, ending: ended?.ending ?? null })),
      [
        { message: "First", ending: TurnStopped.make({}) },
        { message: "Second", ending: null },
      ],
    )
  }).pipe(Effect.provide(layer)),
)

it.effect("does not stop the next Turn when an earlier StartTurn times out", () =>
  withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const secondBegun = yield* Deferred.make<void>()
      const cleaned = yield* Deferred.make<void>()
      const running = new OpenTurn()
      const transcripts = yield* Transcripts
      let calls = 0
      let stops = 0

      const desk = yield* scripted({
        "agent-a": {
          running: true,
          startTurn: (turnId) =>
            Effect.gen(function* () {
              calls += 1

              if (calls === 1) {
                yield* Deferred.succeed(entered, undefined)
                yield* Effect.never
              }

              running.id = turnId
              yield* Deferred.succeed(secondBegun, undefined)
            }),
          stopTurn: (request) =>
            Effect.gen(function* () {
              const left = yield* stopRunningTurn("agent-a", running, request, transcripts)
              stops += 1

              if (stops === 2) yield* Deferred.succeed(cleaned, undefined)

              return left
            }),
        },
      })

      const thread = desk.threads.get("agent-a")
      assert.isDefined(thread)

      yield* Effect.forkChild(desk.turns.send("agent-a", sent("First")))
      yield* Deferred.await(entered)
      yield* deadlineSet
      yield* desk.turns.stop(thread)
      yield* desk.turns.send("agent-a", sent("Second"))
      yield* Deferred.await(secondBegun)
      yield* TestClock.adjust(Duration.millis(30_000))
      yield* Deferred.await(cleaned)

      const { turns } = yield* desk.transcripts.read("agent-a")
      assert.deepStrictEqual(
        turns.map(({ message, ended }) => ({ message, ending: ended?.ending ?? null })),
        [
          { message: "First", ending: TurnStopped.make({}) },
          { message: "Second", ending: null },
        ],
      )
    }),
  ).pipe(Effect.provide(layer)),
)

it.effect("fails a Steer the host never acknowledges instead of sending it again", () =>
  withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
    Effect.gen(function* () {
      const begun = yield* Deferred.make<void>()
      const steerEntered = yield* Deferred.make<void>()

      const desk = yield* scripted({
        "agent-a": {
          running: true,
          startTurn: () => Deferred.succeed(begun, undefined).pipe(Effect.asVoid),
          steer: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(steerEntered, undefined)
              yield* Effect.never
            }),
        },
      })

      const thread = desk.threads.get("agent-a")
      assert.isDefined(thread)

      yield* desk.turns.send("agent-a", sent("Build it"))
      yield* Deferred.await(begun)

      const steered = yield* Effect.forkChild(desk.turns.steer(thread, sent("nudge")))
      yield* Deferred.await(steerEntered)
      yield* deadlineSet
      yield* TestClock.adjust(Duration.millis(30_000))

      const { queued } = yield* desk.transcripts.read("agent-a")
      assert.deepStrictEqual(
        queued.map(({ message }) => message),
        [],
      )

      const error = yield* Fiber.join(steered).pipe(Effect.flip)
      assert.equal(
        error.message,
        "Glass lost touch with the agent while steering, so it may already have your message. If it isn't in the Turn or Queued once the Turn ends, send it again.",
      )
    }),
  ).pipe(Effect.provide(layer)),
)

it.effect("keeps a late reply on a Stopped Turn and one on the next Turn", () =>
  Effect.gen(function* () {
    const desk = yield* scripted({
      "agent-a": {
        running: true,
        stopTurn: () => Effect.succeed(false),
      },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    yield* desk.turns.send("agent-a", sent("First"))
    yield* desk.turns.stop(thread)

    const stopped = yield* desk.transcripts.read("agent-a")
    const first = stopped.turns[0]
    assert.isDefined(first)
    assert.deepStrictEqual(first.ended?.ending, TurnStopped.make({}))

    yield* desk.transcripts.save("agent-a", [
      PartSet.make({
        turnId: first.id,
        index: 0,
        part: TextPart.make({ text: "late" }),
      }),
    ])

    yield* desk.turns.send("agent-a", sent("Second"))
    const running = yield* desk.transcripts.read("agent-a")
    const second = running.turns[1]
    assert.isDefined(second)

    yield* desk.transcripts.save("agent-a", [
      PartSet.make({
        turnId: second.id,
        index: 0,
        part: TextPart.make({ text: "kept" }),
      }),
    ])

    const after = yield* desk.transcripts.read("agent-a")
    assert.deepStrictEqual(after.turns[0]?.parts, [TextPart.make({ text: "late" })])
    assert.deepStrictEqual(after.turns[1]?.parts, [TextPart.make({ text: "kept" })])
  }).pipe(Effect.provide(layer)),
)

it.effect("queues a Steer the host refuses, as it does once the Turn is stopping", () =>
  Effect.gen(function* () {
    const desk = yield* scripted({
      "agent-a": { running: true, steer: () => Effect.fail(notRunning) },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    yield* desk.turns.send("agent-a", sent("Build it"))
    yield* desk.turns.steer(thread, sent("nudge"))

    const { queued } = yield* desk.transcripts.read("agent-a")
    assert.deepStrictEqual(
      queued.map(({ message }) => message),
      ["nudge"],
    )
  }).pipe(Effect.provide(layer)),
)

it.effect("Steers a Queued message into the running Turn, ahead of the ones before it", () =>
  Effect.gen(function* () {
    let steers = 0

    const desk = yield* scripted({
      "agent-a": {
        running: true,
        steer: () =>
          Effect.sync(() => {
            steers += 1
          }),
      },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    yield* desk.turns.send("agent-a", sent("Build it"))
    yield* desk.turns.send("agent-a", sent("Then docs"))
    yield* desk.turns.send("agent-a", sent("Use tabs"))

    const before = yield* desk.transcripts.read("agent-a")
    yield* desk.turns.sendQueued(thread, before.queued[1]?.id ?? "")

    const { queued } = yield* desk.transcripts.read("agent-a")
    assert.equal(steers, 1)
    assert.deepStrictEqual(
      queued.map(({ message }) => message),
      ["Then docs"],
    )
  }).pipe(Effect.provide(layer)),
)

for (const [outcome, error] of [
  ["refuses", notRunning],
  ["may not have", new HostThreadError({ message: "No reply", deliveryUncertain: true })],
] as const) {
  it.effect(`puts a Queued message whose Steer the agent ${outcome} first in the queue`, () =>
    Effect.gen(function* () {
      const desk = yield* scripted({
        "agent-a": { running: true, steer: () => Effect.fail(error) },
      })

      const thread = desk.threads.get("agent-a")
      assert.isDefined(thread)

      yield* desk.turns.send("agent-a", sent("Build it"))
      yield* desk.turns.send("agent-a", sent("Then docs"))
      yield* desk.turns.send("agent-a", sent("Use tabs"))

      const before = yield* desk.transcripts.read("agent-a")
      yield* Effect.exit(desk.turns.sendQueued(thread, before.queued[1]?.id ?? ""))

      const { queued } = yield* desk.transcripts.read("agent-a")
      assert.deepStrictEqual(
        queued.map(({ message }) => message),
        ["Use tabs", "Then docs"],
      )
    }).pipe(Effect.provide(layer)),
  )
}

it.effect("leaves a Queued message waiting when the Turn stops while it's being Steered", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    const desk = yield* scripted({
      "agent-a": {
        running: true,
        steer: () =>
          Effect.gen(function* () {
            const turnId = yield* transcripts.runningTurn("agent-a")
            assert.isNotNull(turnId)

            yield* transcripts.save("agent-a", [
              TurnEnded.make({
                turnId,
                ended: { at: yield* DateTime.now, ending: TurnStopped.make({}) },
              }),
            ])

            return yield* notRunning
          }).pipe(Effect.catchTag("ThreadError", Effect.die)),
      },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    yield* desk.turns.send("agent-a", sent("Build it"))
    yield* desk.turns.send("agent-a", sent("Use tabs"))

    const before = yield* desk.transcripts.read("agent-a")
    yield* desk.turns.sendQueued(thread, before.queued[0]?.id ?? "")

    const { turns, queued } = yield* desk.transcripts.read("agent-a")
    assert.lengthOf(turns, 1)
    assert.deepStrictEqual(
      queued.map(({ message }) => message),
      ["Use tabs"],
    )
  }).pipe(Effect.provide(layer)),
)

for (const [source, error] of [
  [
    "connection",
    new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1006, closeReason: "Dropped" }),
    }),
  ],
  ["agent", new HostThreadError({ message: "No reply", deliveryUncertain: true })],
] as const) {
  it.effect(`fails a Steer whose reply the ${source} lost instead of sending it again`, () =>
    Effect.gen(function* () {
      const desk = yield* scripted({
        "agent-a": {
          running: true,
          steer: () => Effect.fail(error),
        },
      })

      const thread = desk.threads.get("agent-a")
      assert.isDefined(thread)

      yield* desk.turns.send("agent-a", sent("Build it"))
      const failure = yield* desk.turns.steer(thread, sent("nudge")).pipe(Effect.flip)

      const { queued } = yield* desk.transcripts.read("agent-a")
      assert.deepStrictEqual(queued, [])
      assert.equal(
        failure.message,
        "Glass lost touch with the agent while steering, so it may already have your message. If it isn't in the Turn or Queued once the Turn ends, send it again.",
      )
    }).pipe(Effect.provide(layer)),
  )
}

it.effect("queues a Steer that never left Glass", () =>
  Effect.gen(function* () {
    const desk = yield* scripted({
      "agent-a": {
        running: true,
        steer: () =>
          Effect.fail(
            new RpcClientError.RpcClientError({
              reason: new Socket.SocketOpenError({ kind: "Unknown", cause: "Refused" }),
            }),
          ),
      },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    yield* desk.turns.send("agent-a", sent("Build it"))
    yield* desk.turns.steer(thread, sent("nudge"))

    const { queued } = yield* desk.transcripts.read("agent-a")
    assert.deepStrictEqual(
      queued.map(({ message }) => message),
      ["nudge"],
    )
  }).pipe(Effect.provide(layer)),
)

it.effect("queues the Steers a TurnEnded hands back after Stop found the Turn gone, once", () =>
  Effect.gen(function* () {
    const desk = yield* scripted({
      "agent-a": { running: true, stopTurn: () => Effect.succeed(false) },
    })

    const thread = desk.threads.get("agent-a")
    assert.isDefined(thread)

    yield* desk.turns.send("agent-a", sent("Build it"))
    yield* desk.turns.stop(thread)

    const { turns } = yield* desk.transcripts.read("agent-a")
    const turn = turns[0]
    assert.isDefined(turn)
    assert.deepStrictEqual(turn.ended?.ending, TurnStopped.make({}))

    const late = {
      ...TurnEnded.make({
        turnId: turn.id,
        ended: { at: yield* DateTime.now, ending: TurnFailed.make({ reason: "Over budget" }) },
      }),
      steersNotTakenIn: [sent("nudge")],
    }

    yield* desk.transcripts.save("agent-a", [late])
    yield* desk.transcripts.save("agent-a", [late])

    const after = yield* desk.transcripts.read("agent-a")
    assert.deepStrictEqual(after.turns[0]?.ended?.ending, TurnStopped.make({}))
    assert.deepStrictEqual(
      after.queued.map(({ message }) => message),
      ["nudge"],
    )
  }).pipe(Effect.provide(layer)),
)
