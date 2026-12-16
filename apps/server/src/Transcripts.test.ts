import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import {
  applyTranscriptUpdate,
  emptyTranscript,
  AgentStatusesChanged,
  PartAppended,
  PartSet,
  QuestionPart,
  TextPart,
  TurnPart,
  ToolCallPart,
  ToolCallStatusSet,
  type Transcript,
  type TranscriptUpdate,
  TurnDone,
  TurnEnded,
  TurnFailed,
  TurnStarted,
} from "@glass/contracts"
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Predicate,
  Queue,
  Schema,
  Stream,
} from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { inspect } from "node:util"
import { signalingSqlClient } from "../test/signalingSqlClient"
import { until } from "../test/until"
import { migrationLoader } from "./Migrations"
import { RECENT_TURNS, Transcripts, type StartedTurn } from "./Transcripts"
import { wideEvents } from "./wideEvents"

const database = SqliteClient.layer({ filename: ":memory:" })

const transcriptsLayer = Transcripts.layer.pipe(
  Layer.provide(SqliteMigrator.layer({ loader: migrationLoader })),
  Layer.provide(database),
)

it.live("hands its harness only the Turns Glass started, not one the Thread started itself", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const started = yield* transcripts.subscribeStarted
    const at = yield* DateTime.now

    yield* transcripts.save("agent-1", [
      TurnStarted.make({
        turnId: "woke",
        message: "",
        images: [],
        context: null,
        feedback: [],
        sentAt: at,
      }),
    ])
    yield* transcripts.startOrQueue("agent-1", { message: "Next", images: [], context: null })
    yield* transcripts.save("agent-1", [
      TurnEnded.make({ turnId: "woke", ended: { at, ending: TurnDone.make({}) } }),
    ])

    const first = yield* until(started)
    assert.equal(first.message, "Next")

    const { turns } = yield* transcripts.read("agent-1")
    assert.deepStrictEqual(
      turns.map(({ message }) => message),
      ["", "Next"],
    )
  }).pipe(Effect.scoped, Effect.provide(transcriptsLayer)),
)

it.live("writes nothing through a Turn another Thread owns", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    yield* transcripts.startOrQueue("agent-1", { message: "Build it", images: [], context: null })
    const turnId = (yield* transcripts.runningTurn("agent-1")) ?? ""
    yield* transcripts.save("agent-1", [
      PartSet.make({ turnId, index: 0, part: TextPart.make({ text: "Mine" }) }),
    ])
    const before = yield* transcripts.read("agent-1")

    yield* transcripts.save("agent-2", [
      PartSet.make({ turnId, index: 0, part: TextPart.make({ text: "Forged" }) }),
      PartSet.make({ turnId, index: 1, part: TextPart.make({ text: "Forged" }) }),
      PartAppended.make({ turnId, index: 0, text: " and forged" }),
      TurnEnded.make({ turnId, ended: { at: yield* DateTime.now, ending: TurnDone.make({}) } }),
    ])

    assert.deepStrictEqual(yield* transcripts.read("agent-1"), before)
  }).pipe(Effect.provide(transcriptsLayer)),
)

it.live("logs why a Thread's transcript couldn't be removed", () => {
  const logged: Array<string> = []
  const logger = Logger.make(({ message }) => logged.push(inspect(message, { depth: null })))

  return Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const sql = yield* SqlClient.SqlClient
    yield* sql`DROP TABLE visualization`

    const failure = yield* Effect.flip(transcripts.remove("agent-1", Effect.void))

    assert.equal(failure.message, "Couldn't read or save the Thread's transcript. Try again.")
    assert.lengthOf(logged, 1)
    assert.include(logged[0], "no such table: visualization")
  }).pipe(
    Effect.provide(Layer.provideMerge(transcriptsLayer, database)),
    Effect.provide(Logger.layer([logger])),
  )
})

it.live("shows a Thread's Agent statuses until Glass loses the Thread", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    yield* transcripts.save("agent-1", [
      AgentStatusesChanged.make({ agentStatuses: ["Plan mode"] }),
    ])
    assert.deepStrictEqual((yield* transcripts.read("agent-1")).agentStatuses, ["Plan mode"])

    yield* transcripts.advanceThreads(["agent-1"], { type: "notOnHost" })
    assert.deepStrictEqual((yield* transcripts.read("agent-1")).agentStatuses, [])
  }).pipe(Effect.provide(transcriptsLayer)),
)

it.live("counts a Thread as backgrounded while its agent has background tasks", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    const backgrounded = (holds: (ids: ReadonlySet<string>) => boolean) =>
      until(transcripts.backgrounded, holds)

    yield* transcripts.save("agent-1", [
      AgentStatusesChanged.make({
        agentStatuses: [],
        backgroundTasks: [
          {
            taskId: "task-1",
            kind: "command",
            description: "Install dependencies",
            toolCallId: null,
            startedAt: yield* DateTime.now,
          },
        ],
      }),
    ])
    yield* backgrounded((ids) => ids.has("agent-1"))

    yield* transcripts.save("agent-1", [AgentStatusesChanged.make({ agentStatuses: [] })])
    yield* backgrounded((ids) => !ids.has("agent-1"))
  }).pipe(Effect.provide(transcriptsLayer)),
)

const TurnUnit = Schema.Struct({
  level: Schema.String,
  event: Schema.String,
  outcome: Schema.String,
  error: Schema.optional(Schema.Struct({ tag: Schema.String, message: Schema.String })),
  duration_ms: Schema.Number,
  thread_id: Schema.String,
  turn_id: Schema.String,
  ending: Schema.String,
  harness: Schema.Null,
  tool_calls: Schema.Number,
  failed_tool_calls: Schema.Number,
})

const decodeTurnUnit = Schema.decodeUnknownSync(Schema.fromJsonString(TurnUnit))

it.effect("records a Turn as a unit of work when it ends", () =>
  Effect.gen(function* () {
    const lines: Array<typeof TurnUnit.Type> = []
    const transcripts = yield* Transcripts
    yield* transcripts.startOrQueue("agent-1", { message: "Build it", images: [], context: null })
    const turnId = (yield* transcripts.runningTurn("agent-1")) ?? ""

    const toolCall = (index: number, status: "done" | "failed") =>
      PartSet.make({
        turnId,
        index,
        part: ToolCallPart.make({
          toolCallId: `call-${index}`,
          name: "Bash",
          inputSummary: "pnpm test",
          input: "{}",
          output: null,
          status,
          parentToolCallId: null,
        }),
      })

    yield* transcripts.save("agent-1", [toolCall(0, "done"), toolCall(1, "failed")])
    yield* TestClock.adjust("3 seconds")

    yield* transcripts
      .save("agent-1", [
        TurnEnded.make({
          turnId,
          ended: { at: yield* DateTime.now, ending: TurnFailed.make({ reason: "pi exited" }) },
        }),
      ])
      .pipe(Effect.provide(wideEvents("backend", (line) => lines.push(decodeTurnUnit(line)))))

    assert.deepStrictEqual(lines, [
      {
        level: "WARN",
        event: "Turn",
        outcome: "failure",
        error: { tag: "TurnFailure", message: "pi exited" },
        duration_ms: 3000,
        thread_id: "agent-1",
        turn_id: turnId,
        ending: "Failed",
        harness: null,
        tool_calls: 2,
        failed_tool_calls: 1,
      },
    ])
  }).pipe(Effect.provide(transcriptsLayer)),
)

it.effect("marks a tool call failed in the Turn that started it, after that Turn ended", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const at = yield* DateTime.now

    const agentCall = ToolCallPart.make({
      toolCallId: "toolu_1",
      name: "Agent",
      inputSummary: "Trace it",
      input: "{}",
      output: "Launched",
      status: "done",
      parentToolCallId: null,
    })

    yield* transcripts.save("agent-1", [
      TurnStarted.make({
        turnId: "turn-1",
        message: "Trace it",
        images: [],
        context: null,
        feedback: [],
        sentAt: at,
      }),
      PartSet.make({ turnId: "turn-1", index: 0, part: agentCall }),
      TurnEnded.make({ turnId: "turn-1", ended: { at, ending: TurnDone.make({}) } }),
    ])
    yield* transcripts.save("agent-1", [
      ToolCallStatusSet.make({ toolCallId: "toolu_1", status: "failed" }),
    ])

    assert.deepStrictEqual((yield* transcripts.read("agent-1")).turns[0]?.parts, [
      ToolCallPart.make({ ...agentCall, status: "failed" }),
    ])
  }).pipe(Effect.provide(transcriptsLayer)),
)

const turnIds = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => `turn-${from + index}`)

const addEndedTurns = Effect.fnUntraced(function* (agentId: string, ids: ReadonlyArray<string>) {
  const transcripts = yield* Transcripts
  const at = yield* DateTime.now

  for (const turnId of ids)
    yield* transcripts.save(agentId, [
      TurnStarted.make({
        turnId,
        message: turnId,
        images: [],
        context: null,
        feedback: [],
        sentAt: at,
      }),
      TurnEnded.make({ turnId, ended: { at, ending: TurnDone.make({}) } }),
    ])
})

it.effect(
  "reads only the latest Turns and pages back with a cursor that holds as Turns arrive",
  () =>
    Effect.gen(function* () {
      const transcripts = yield* Transcripts
      yield* addEndedTurns("agent-1", turnIds(1, 45))

      const pull = yield* Stream.toPull(transcripts.watch("agent-1"))
      let transcript = (yield* pull).reduce(applyTranscriptUpdate, emptyTranscript)

      assert.deepStrictEqual(
        transcript.turns.map(({ id }) => id),
        turnIds(46 - RECENT_TURNS, 45),
      )
      assert.equal(transcript.earlierTurns, 45 - RECENT_TURNS)

      yield* addEndedTurns("agent-1", turnIds(46, 47))

      while (transcript.earlierTurns > 0) {
        const before = transcript.turns[0]?.id ?? ""
        yield* transcripts.loadEarlier("agent-1", before)

        while (transcript.turns[0]?.id === before)
          transcript = (yield* pull).reduce(applyTranscriptUpdate, transcript)
      }

      while (transcript.turns.at(-1)?.ended === null || transcript.turns.at(-1)?.id !== "turn-47")
        transcript = (yield* pull).reduce(applyTranscriptUpdate, transcript)

      assert.deepStrictEqual(
        transcript.turns.map(({ id }) => id),
        turnIds(1, 47),
      )
      assert.deepStrictEqual(
        (yield* transcripts.read("agent-1", 3)).turns.map(({ id }) => id),
        turnIds(45, 47),
      )
    }).pipe(Effect.scoped, Effect.provide(transcriptsLayer)),
)

const textOf = (transcript: Transcript, turnId: string) =>
  transcript.turns
    .find(({ id }) => id === turnId)
    ?.parts.flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : []))
    .join("")

it.effect("shows a watch a Turn sent again without the parts of its lost attempt", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    yield* transcripts.startIfIdle(
      "agent-1",
      { message: "Tell it", images: [], feedback: [], context: null, redelivers: true },
      () => Effect.void,
    )
    const turnId = yield* transcripts.runningTurn("agent-1")
    assert.isNotNull(turnId)
    yield* transcripts.advance("agent-1", turnId, { type: "handOver" })
    yield* transcripts.save("agent-1", [
      PartSet.make({ turnId, index: 0, part: TextPart.make({ text: "First try" }) }),
    ])

    const pull = yield* Stream.toPull(transcripts.watch("agent-1"))
    let transcript = (yield* pull).reduce(applyTranscriptUpdate, emptyTranscript)
    assert.equal(textOf(transcript, turnId), "First try")

    yield* transcripts.advanceThreads(["agent-1"], { type: "notOnHost" })

    while (textOf(transcript, turnId) !== "")
      transcript = (yield* pull).reduce(applyTranscriptUpdate, transcript)

    assert.isNull(transcript.turns.find(({ id }) => id === turnId)?.ended)
  }).pipe(Effect.scoped, Effect.provide(transcriptsLayer)),
)

it.effect(
  "hands earlier Turns to a watch in order with its events, so a Turn changed while unloaded changes once",
  () =>
    Effect.gen(function* () {
      const transcripts = yield* Transcripts
      const at = yield* DateTime.now

      yield* transcripts.save("agent-1", [
        TurnStarted.make({
          turnId: "cut-off",
          message: "Build it",
          images: [],
          context: null,
          feedback: [],
          sentAt: at,
        }),
        PartSet.make({ turnId: "cut-off", index: 0, part: TextPart.make({ text: "Hel" }) }),
      ])
      yield* transcripts.advanceThreads(["agent-1"], { type: "notOnHost" })
      yield* addEndedTurns("agent-1", turnIds(1, RECENT_TURNS))

      const pull = yield* Stream.toPull(transcripts.watch("agent-1"))
      const seen: Array<TranscriptUpdate> = [...(yield* pull)]
      let transcript = seen.reduce(applyTranscriptUpdate, emptyTranscript)

      assert.equal(transcript.earlierTurns, 1)
      assert.isUndefined(textOf(transcript, "cut-off"))

      yield* transcripts.save("agent-1", [
        PartAppended.make({ turnId: "cut-off", index: 0, text: "lo" }),
        TurnEnded.make({ turnId: "cut-off", ended: { at, ending: TurnDone.make({}) } }),
      ])
      yield* transcripts.loadEarlier("agent-1", "turn-1")
      yield* transcripts.save("agent-1", [
        PartAppended.make({ turnId: "cut-off", index: 0, text: "!" }),
      ])

      const afterPage = () =>
        seen.slice(seen.findIndex((update) => Predicate.isTagged(update, "EarlierTurns")) + 1)

      while (
        !seen.some((update) => Predicate.isTagged(update, "EarlierTurns")) ||
        !afterPage().some((update) => Predicate.isTagged(update, "PartAppended"))
      ) {
        const next = yield* pull
        seen.push(...next)
        transcript = next.reduce(applyTranscriptUpdate, transcript)
      }

      assert.deepStrictEqual(
        transcript.turns.map(({ id }) => id),
        ["cut-off", ...turnIds(1, RECENT_TURNS)],
      )
      assert.equal(transcript.earlierTurns, 0)
      assert.equal(textOf(transcript, "cut-off"), "Hello!")
      assert.deepStrictEqual(transcript.turns[0]?.ended?.ending, TurnDone.make({}))
    }).pipe(Effect.scoped, Effect.provide(transcriptsLayer)),
)

const interruptAtCommit = <A, E>(effect: Effect.Effect<A, E>, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    assert.isFalse(yield* Deferred.isDone(reached))

    const fiber = yield* Effect.forkChild(effect)

    yield* Deferred.await(reached)
    yield* Fiber.interrupt(fiber)
    assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(fiber)))
  })

it.effect(
  "keeps an ended Turn after an interrupt once its commit has signaled, and stops listing that Thread as working",
  () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>()

      const inner = yield* Layer.build(
        SqliteMigrator.layer({ loader: migrationLoader }).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
        ),
      )

      const innerSql = Context.get(inner, SqlClient.SqlClient)

      yield* innerSql`INSERT INTO thread ${innerSql.insert({
        id: "agent-1",
        name: "agent-1",
        owner: "glass-demo",
        repo: "greeter",
        base_branch: "main",
        harness: "pi",
        folder: "agent-1",
        created_at: "2026-11-20T00:00:00.000Z",
      })}`
      yield* innerSql`
        INSERT INTO thread_turn (id, thread_id, message, sent_at, phase)
        VALUES ('turn-1', 'agent-1', 'Build it', '2026-11-20T00:00:00.000Z', 'delivered')
      `

      // WARNING: Match COMMIT. An UPDATE inside the transaction signals before COMMIT, and an interrupt there rolls the write back.
      const signaled = signalingSqlClient(/^COMMIT$/, reached).pipe(
        Layer.provide(Layer.succeed(SqlClient.SqlClient, innerSql)),
      )

      const { transcripts, sql } = yield* Effect.gen(function* () {
        return { transcripts: yield* Transcripts, sql: yield* SqlClient.SqlClient }
      }).pipe(Effect.provide(Transcripts.layer.pipe(Layer.provideMerge(signaled))))

      assert.isTrue((yield* until(transcripts.running)).has("agent-1"))
      assert.isFalse((yield* until(transcripts.unseen)).has("agent-1"))
      yield* interruptAtCommit(
        transcripts.advance("agent-1", "turn-1", {
          type: "hostEnded",
          ended: { at: yield* DateTime.now, ending: TurnDone.make({}) },
        }),
        reached,
      )

      const [row] = yield* sql<{ readonly ended: string | null }>`
        SELECT ended FROM thread_turn WHERE id = 'turn-1'
      `

      assert.isNotNull(row?.ended)
      assert.isFalse((yield* until(transcripts.running)).has("agent-1"))
      assert.isTrue((yield* until(transcripts.unseen)).has("agent-1"))
    }),
)

const waitingQuestion = Schema.encodeSync(Schema.fromJsonString(TurnPart))(
  QuestionPart.make({
    requestId: "question-1",
    status: "waiting",
    answers: null,
    questions: [
      {
        header: null,
        question: "Continue?",
        detail: null,
        options: [],
        multiSelect: false,
        freeText: true,
      },
    ],
  }),
)

const interruptedTurnFixture = Effect.gen(function* () {
  const reached = yield* Deferred.make<void>()

  const inner = yield* Layer.build(
    SqliteMigrator.layer({ loader: migrationLoader }).pipe(
      Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
    ),
  )

  const innerSql = Context.get(inner, SqlClient.SqlClient)

  yield* innerSql`INSERT INTO thread ${innerSql.insert({
    id: "agent-1",
    name: "agent-1",
    owner: "glass-demo",
    repo: "greeter",
    base_branch: "main",
    harness: "pi",
    folder: "agent-1",
    created_at: "2026-11-20T00:00:00.000Z",
  })}`
  yield* innerSql`
    INSERT INTO thread_turn (id, thread_id, message, sent_at, phase, redelivers)
    VALUES ('turn-1', 'agent-1', 'Tell it', '2026-11-20T00:00:00.000Z', 'delivered', 1)
  `
  yield* innerSql`
    INSERT INTO thread_turn_part (turn_id, position, part)
    VALUES ('turn-1', 0, ${waitingQuestion})
  `

  // WARNING: Match COMMIT. An UPDATE inside the transaction signals before COMMIT, and an interrupt there rolls the write back.
  const signaled = signalingSqlClient(/^COMMIT$/, reached).pipe(
    Layer.provide(Layer.succeed(SqlClient.SqlClient, innerSql)),
  )

  const services = yield* Layer.build(Transcripts.layer.pipe(Layer.provideMerge(signaled)))

  return {
    transcripts: Context.get(services, Transcripts),
    sql: Context.get(services, SqlClient.SqlClient),
    reached,
  }
})

it.effect("clears a removed transcript's mirrors when interrupted at commit", () =>
  Effect.gen(function* () {
    const { transcripts, sql, reached } = yield* interruptedTurnFixture

    assert.isTrue((yield* transcripts.runningNow).has("agent-1"))
    assert.isTrue(yield* transcripts.isWaiting("agent-1"))

    yield* interruptAtCommit(transcripts.remove("agent-1", Effect.void), reached)
    assert.isEmpty(yield* sql`SELECT id FROM thread_turn WHERE thread_id = 'agent-1'`)
    assert.isFalse((yield* transcripts.runningNow).has("agent-1"))
    assert.isFalse(yield* transcripts.isWaiting("agent-1"))
  }),
)

it.effect(
  "hands a redelivered Turn back when interrupted after its commit, so the lost attempt stops showing as working",
  () =>
    Effect.gen(function* () {
      const { transcripts, sql, reached } = yield* interruptedTurnFixture
      const handed = yield* Queue.unbounded<StartedTurn>()

      yield* transcripts.subscribeStarted.pipe(
        Effect.flatMap((events) => Stream.runForEach(events, (turn) => Queue.offer(handed, turn))),
        Effect.forkScoped,
      )

      yield* transcripts.setStatus("agent-1", "Still working")

      assert.isTrue(yield* transcripts.isWaiting("agent-1"))
      assert.equal((yield* transcripts.read("agent-1")).status, "Still working")
      assert.isTrue((yield* until(transcripts.running)).has("agent-1"))
      yield* interruptAtCommit(
        transcripts.advance("agent-1", "turn-1", { type: "notOnHost" }),
        reached,
      )

      const [row] = yield* sql<{ readonly phase: string | null; readonly ended: string | null }>`
        SELECT phase, ended FROM thread_turn WHERE id = 'turn-1'
      `

      const parts = yield* sql`SELECT part FROM thread_turn_part WHERE turn_id = 'turn-1'`

      assert.equal(row?.phase, "sent")
      assert.isNull(row?.ended)
      assert.equal(parts.length, 0)
      assert.isNull((yield* transcripts.read("agent-1")).status)
      assert.isFalse(yield* transcripts.isWaiting("agent-1"))
      assert.equal(textOf(yield* transcripts.read("agent-1"), "turn-1"), "")
      assert.isTrue((yield* until(transcripts.running)).has("agent-1"))

      const again = yield* Queue.take(handed)

      assert.equal(again.turnId, "turn-1")
      assert.equal(again.threadId, "agent-1")
    }),
)
