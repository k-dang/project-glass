import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import {
  applyTranscriptUpdate,
  emptyTranscript,
  AgentStatusesChanged,
  BackgroundWorkEnded,
  isRequestPart,
  PartAppended,
  PartSet,
  QuestionPart,
  TextPart,
  TurnPart,
  ToolCallPart,
  ToolCallStatusSet,
  type Transcript,
  type TranscriptUpdate,
  type TurnContext,
  TurnCutOff,
  type TurnEnd,
  TurnDone,
  TurnEnded,
  TurnFailed,
  TurnInterrupted,
  ThreadError,
  TurnStarted,
  Update,
} from "@glass/contracts"
import {
  Cause,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  Queue,
  Schema,
  Stream,
} from "effect"
import { RpcClientError } from "effect/rpc"
import { Socket } from "effect/socket"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { interruptedAt, signaled, type SqlWrite } from "../test/signalingSqlClient"
import { until } from "../test/until"
import type { JournalEntry } from "./agentHost/protocol"
import { followJournal, JOURNAL_APPEND_WINDOW } from "./hostJournal"
import { migrationLoader } from "./Migrations"
import { RECENT_TURNS, Transcripts } from "./Transcripts"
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

it.effect("queues a handoff only with its switch saved, and never for a Turn being stopped", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const sql = yield* SqlClient.SqlClient
    yield* insertThread(sql, "agent-1")

    yield* transcripts.save("agent-1", [
      TurnStarted.make({
        turnId: "turn-1",
        message: "",
        images: [],
        context: null,
        feedback: [],
        sentAt: yield* DateTime.now,
      }),
    ])

    const renamed = sql`UPDATE thread SET name = 'Switched' WHERE id = 'agent-1'`.pipe(Effect.orDie)

    const handOff = (switchHarness: Effect.Effect<void, ThreadError>) =>
      transcripts
        .queueHandoff(
          "agent-1",
          "turn-1",
          { message: "Add the tests", images: [], context: null },
          switchHarness,
        )
        .pipe(Effect.flip)

    const nothingSaved = Effect.gen(function* () {
      assert.lengthOf((yield* transcripts.read("agent-1")).queued, 0)
      assert.lengthOf(yield* sql`SELECT id FROM thread WHERE name = 'Switched'`, 0)
    })

    const unsaved = new ThreadError({ message: "Couldn't save" })
    assert.equal(yield* handOff(Effect.andThen(renamed, Effect.fail(unsaved))), unsaved)
    yield* nothingSaved

    const stopped = yield* transcripts.advance("agent-1", "turn-1", { type: "stop" })
    assert.equal(stopped?.after.phase, "stopping")
    assert.include((yield* handOff(Effect.asVoid(renamed))).message, "still running")
    yield* nothingSaved
  }).pipe(Effect.provide(Layer.provideMerge(transcriptsLayer, database))),
)

it.live("counts a Lead's Update as unseen only once the Lead writes something", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const sql = yield* SqlClient.SqlClient
    yield* insertThread(sql, "agent-1")
    yield* insertThread(sql, "lead-1")
    yield* sql`INSERT INTO lead (thread_id, mark) VALUES ('lead-1', 'compass')`
    const start = yield* DateTime.now

    const endUpdate = Effect.fnUntraced(function* (
      threadId: string,
      minute: number,
      text: string | null,
      ending: TurnEnd["ending"] = TurnDone.make({}),
    ) {
      const at = DateTime.add(start, { minutes: minute })
      const turnId = `${threadId}-${minute}`

      yield* transcripts.save(threadId, [
        TurnStarted.make({
          turnId,
          message: "",
          images: [],
          context: Update.make({ subscriptions: [] }),
          feedback: [],
          sentAt: at,
        }),
        ...(text === null
          ? []
          : [PartSet.make({ turnId, index: 0, part: TextPart.make({ text }) })]),
        TurnEnded.make({ turnId, ended: { at, ending } }),
      ])

      const unseen = (yield* until(transcripts.unseen)).get(threadId)

      return unseen && DateTime.distance(start, unseen.at).pipe(Duration.toMinutes)
    })

    assert.strictEqual(yield* endUpdate("agent-1", 1, null), 1)
    assert.isUndefined(yield* endUpdate("lead-1", 1, null))
    assert.isUndefined(yield* endUpdate("lead-1", 2, " \n"))
    assert.strictEqual(yield* endUpdate("lead-1", 3, "Pick a name."), 3)
    assert.strictEqual(yield* endUpdate("lead-1", 4, null), 3)

    yield* transcripts.save("lead-1", [
      TurnStarted.make({
        turnId: "asked",
        message: "Tidy your Notes",
        images: [],
        context: null,
        feedback: [],
        sentAt: start,
      }),
      TurnEnded.make({
        turnId: "asked",
        ended: { at: DateTime.add(start, { minutes: 4 }), ending: TurnDone.make({}) },
      }),
    ])
    assert.isTrue(
      DateTime.Equivalence(
        (yield* until(transcripts.unseen)).get("lead-1")?.at ?? start,
        DateTime.add(start, { minutes: 4 }),
      ),
    )

    yield* transcripts.markSeen("lead-1", DateTime.add(start, { minutes: 4 }))
    assert.isUndefined((yield* until(transcripts.unseen)).get("lead-1"))
    assert.strictEqual(
      yield* endUpdate("lead-1", 5, null, TurnFailed.make({ reason: "It broke." })),
      5,
    )
    assert.isUndefined(yield* endUpdate("lead-1", 6, null))

    yield* endUpdate("lead-1", 7, "Pick a color.")
    yield* endUpdate("lead-1", 8, null, TurnCutOff.make({}))
    assert.strictEqual(yield* endUpdate("lead-1", 9, null), 7)
  }).pipe(Effect.provide(transcriptsLayer.pipe(Layer.provideMerge(database)))),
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

  return Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const sql = yield* SqlClient.SqlClient
    yield* sql`DROP TABLE visualization`

    const failure = yield* Effect.flip(transcripts.remove("agent-1", []))

    assert.equal(failure.message, "Couldn't read or save the Thread's transcript. Try again.")
    assert.lengthOf(logged, 1)
    assert.include(JSON.parse(logged[0]!).error.message, "no such table: visualization")
  }).pipe(
    Effect.provide(Layer.provideMerge(transcriptsLayer, database)),
    Effect.provide(wideEvents("backend", (line) => logged.push(line))),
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

const backgroundTask = (kind: "command" | "subagent") =>
  DateTime.now.pipe(
    Effect.map((startedAt) => ({
      taskId: kind,
      kind,
      description: "Work on it",
      toolCallId: null,
      startedAt,
    })),
  )

it.live("tells a Thread's running commands from background work that will report back", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    const activityWith = Effect.fnUntraced(function* (
      shown: Parameters<typeof AgentStatusesChanged.make>[0],
    ) {
      yield* transcripts.save("agent-1", [AgentStatusesChanged.make(shown)])

      return (yield* transcripts.backgroundActivityNow).get("agent-1")
    })

    const command = yield* backgroundTask("command")
    const subagent = yield* backgroundTask("subagent")

    assert.strictEqual(yield* activityWith({ backgroundTasks: [command] }), "commandsOnly")
    assert.strictEqual(yield* activityWith({ backgroundTasks: [command, subagent] }), "reportsBack")
    assert.strictEqual(
      yield* activityWith({ backgroundTasks: [command], awaitsTurn: true }),
      "reportsBack",
    )
    assert.strictEqual(yield* activityWith({ awaitsTurn: true }), "reportsBack")
    assert.isUndefined(yield* activityWith({}))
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
    const threadId = "f5268cfd-5732-4438-9625-0d61d524fc04"
    const lines: Array<typeof TurnUnit.Type> = []
    const transcripts = yield* Transcripts
    yield* transcripts.startOrQueue(threadId, { message: "Build it", images: [], context: null })
    const turnId = (yield* transcripts.runningTurn(threadId)) ?? ""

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

    yield* transcripts.save(threadId, [toolCall(0, "done"), toolCall(1, "failed")])
    yield* TestClock.adjust("3 seconds")

    yield* transcripts
      .save(threadId, [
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
        thread_id: threadId,
        turn_id: turnId,
        ending: "Failed",
        harness: null,
        tool_calls: 2,
        failed_tool_calls: 1,
      },
    ])
  }).pipe(Effect.provide(transcriptsLayer)),
)

it.effect("keeps what ran each Turn when its Thread's model changes", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const sql = yield* SqlClient.SqlClient
    const at = yield* DateTime.now
    yield* insertThread(sql, "agent-1")
    yield* sql`UPDATE thread SET harness = 'pi', model = 'first' WHERE id = 'agent-1'`

    const end = (turnId: string) =>
      TurnEnded.make({ turnId, ended: { at, ending: TurnDone.make({}) } })

    yield* transcripts.startOrQueue("agent-1", { message: "Build", images: [], context: null })
    const sent = (yield* transcripts.runningTurn("agent-1")) ?? ""
    const pull = yield* Stream.toPull(transcripts.watch("agent-1"))
    const shown = (yield* pull).reduce(applyTranscriptUpdate, emptyTranscript)
    yield* transcripts.advance("agent-1", sent, {
      type: "handOver",
      ranOn: { harness: "pi", model: "second" },
    })
    assert.deepStrictEqual(
      (yield* pull).reduce(applyTranscriptUpdate, shown).turns.map(({ ranOn }) => ranOn),
      [{ harness: "pi", model: "second" }],
    )
    yield* sql`UPDATE thread SET model = 'third' WHERE id = 'agent-1'`

    yield* transcripts.save("agent-1", [
      end(sent),
      TurnStarted.make({
        turnId: "woke",
        message: "",
        images: [],
        context: null,
        feedback: [],
        sentAt: at,
      }),
      end("woke"),
    ])
    yield* transcripts.startOrQueue("agent-1", { message: "Go on", images: [], context: null })

    assert.deepStrictEqual(
      (yield* transcripts.read("agent-1")).turns.map(({ ranOn }) => ranOn),
      [
        { harness: "pi", model: "second" },
        { harness: "pi", model: "second" },
        { harness: "pi", model: "third" },
      ],
    )
  }).pipe(Effect.provide(Layer.provideMerge(transcriptsLayer, database))),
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

const addEndedTurns = Effect.fnUntraced(function* (
  agentId: string,
  ids: ReadonlyArray<string>,
  context: TurnContext | null = null,
) {
  const transcripts = yield* Transcripts
  const at = yield* DateTime.now

  for (const turnId of ids)
    yield* transcripts.save(agentId, [
      TurnStarted.make({
        turnId,
        message: turnId,
        images: [],
        context,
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

it.effect("starts each page at the Turn that began a row, not at one that started on its own", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts

    const context = BackgroundWorkEnded.make({
      work: [{ kind: "command", description: "pnpm test", outcome: "completed" }],
    })

    yield* addEndedTurns("agent-1", turnIds(1, 23))
    yield* addEndedTurns("agent-1", turnIds(24, 24), context)
    yield* addEndedTurns("agent-1", turnIds(25, 44))
    yield* addEndedTurns("agent-1", turnIds(45, 71), context)
    yield* addEndedTurns("agent-1", turnIds(72, 90))

    const pull = yield* Stream.toPull(transcripts.watch("agent-1"))
    let transcript = (yield* pull).reduce(applyTranscriptUpdate, emptyTranscript)

    assert.deepStrictEqual(
      transcript.turns.map(({ id }) => id),
      turnIds(44, 90),
    )
    assert.equal(transcript.earlierTurns, 43)

    yield* transcripts.loadEarlier("agent-1", "turn-44")
    transcript = (yield* pull).reduce(applyTranscriptUpdate, transcript)

    assert.deepStrictEqual(
      transcript.turns.map(({ id }) => id),
      turnIds(23, 90),
    )
    assert.equal(transcript.earlierTurns, 22)
  }).pipe(Effect.scoped, Effect.provide(transcriptsLayer)),
)

it.effect("reads one Turn by its id, however old, and waits for one not saved yet", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    yield* addEndedTurns("agent-1", turnIds(1, 45))
    assert.equal((yield* transcripts.startedTurn("agent-1", "turn-1")).message, "turn-1")

    const waiting = yield* transcripts
      .startedTurn("agent-1", "turn-47")
      .pipe(Effect.forkChild({ startImmediately: true }))

    yield* addEndedTurns("agent-1", turnIds(46, 47))
    assert.equal((yield* Fiber.join(waiting)).message, "turn-47")
  }).pipe(Effect.scoped, Effect.provide(transcriptsLayer)),
)

const textOf = (transcript: Transcript, turnId: string) =>
  transcript.turns
    .find(({ id }) => id === turnId)
    ?.parts.flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : []))
    .join("")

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

    assert.isTrue(Exit.hasInterrupts(yield* interruptedAt(effect, reached)))
  })

it.effect(
  "keeps an ended Turn after an interrupt once its commit has signaled, and stops listing that Thread as working",
  () =>
    Effect.gen(function* () {
      const { transcripts, sql, reached } = yield* interruptedTurnFixture("UPDATE thread_turn")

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

const interruptedTurnFixture = Effect.fnUntraced(function* (target: SqlWrite) {
  const reached = yield* Deferred.make<void>()
  const watched = yield* signaled(target, reached)
  const sql = Context.get(yield* Layer.build(watched), SqlClient.SqlClient)

  yield* sql`INSERT INTO thread ${sql.insert({
    id: "agent-1",
    name: "agent-1",
    owner: "glass-demo",
    repo: "greeter",
    base_branch: "main",
    harness: "pi",
    folder: "agent-1",
    created_at: "2026-11-20T00:00:00.000Z",
  })}`
  yield* sql`
    INSERT INTO thread_turn (id, thread_id, message, sent_at, phase)
    VALUES ('turn-1', 'agent-1', 'Tell it', '2026-11-20T00:00:00.000Z', 'delivered')
  `
  yield* sql`
    INSERT INTO thread_turn_part (turn_id, position, part)
    VALUES ('turn-1', 0, ${waitingQuestion})
  `

  const services = yield* Layer.build(
    Transcripts.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql))),
  )

  return {
    transcripts: Context.get(services, Transcripts),
    sql,
    reached,
  }
})

it.effect("clears a removed transcript's mirrors when interrupted at commit", () =>
  Effect.gen(function* () {
    const { transcripts, sql, reached } = yield* interruptedTurnFixture("DELETE FROM thread_turn")

    assert.isTrue((yield* transcripts.runningNow).has("agent-1"))
    assert.isTrue(yield* transcripts.isWaiting("agent-1"))

    yield* interruptAtCommit(transcripts.remove("agent-1", []), reached)
    assert.isEmpty(yield* sql`SELECT id FROM thread_turn WHERE thread_id = 'agent-1'`)
    assert.isFalse((yield* transcripts.runningNow).has("agent-1"))
    assert.isFalse(yield* transcripts.isWaiting("agent-1"))
  }),
)

const textPart = Schema.encodeSync(Schema.fromJsonString(TurnPart))(
  TextPart.make({ text: "Earlier work." }),
)

const endedTurn = JSON.stringify({
  at: "2026-11-20T00:03:00.000Z",
  ending: TurnDone.make({}),
})

const insertThread = (sql: SqlClient.SqlClient, id: string) =>
  sql`INSERT INTO thread ${sql.insert({
    id,
    name: id,
    owner: "glass-demo",
    repo: "greeter",
    base_branch: "main",
    harness: "pi",
    folder: id,
    created_at: "2026-11-20T00:00:00.000Z",
  })}`

it.effect(
  "seeds waiting requests from unfinished Turns and ignores leftover waiting parts on ended Turns",
  () =>
    Effect.gen(function* () {
      const sqlite = yield* Layer.build(
        SqliteMigrator.layer({ loader: migrationLoader }).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
        ),
      )

      const sql = Context.get(sqlite, SqlClient.SqlClient)

      yield* insertThread(sql, "waiting-thread")
      yield* insertThread(sql, "ended-thread")
      yield* insertThread(sql, "history-thread")

      yield* sql`
        INSERT INTO thread_turn (id, thread_id, message, sent_at, phase)
        VALUES ('waiting-turn', 'waiting-thread', 'Ask', '2026-11-20T00:00:00.000Z', 'delivered')
      `
      yield* sql`
        INSERT INTO thread_turn_part (turn_id, position, part)
        VALUES ('waiting-turn', 0, ${waitingQuestion})
      `

      yield* sql`
        INSERT INTO thread_turn (id, thread_id, message, sent_at, phase, ended, host_ended)
        VALUES (
          'ended-turn', 'ended-thread', 'Ask', '2026-11-20T00:00:00.000Z', NULL, ${endedTurn}, 1
        )
      `
      yield* sql`
        INSERT INTO thread_turn_part (turn_id, position, part)
        VALUES ('ended-turn', 0, ${waitingQuestion})
      `

      for (let turn = 0; turn < 8; turn++) {
        const turnId = `history-turn-${turn}`
        yield* sql`
          INSERT INTO thread_turn (
            id, thread_id, message, sent_at, phase, ended, host_ended
          )
          VALUES (
            ${turnId}, 'history-thread', 'Keep going', '2026-11-20T00:00:00.000Z',
            NULL, ${endedTurn}, 1
          )
        `
        yield* sql`
          INSERT INTO thread_turn_part (turn_id, position, part)
          VALUES (${turnId}, 0, ${textPart})
        `
      }

      const transcripts = Context.get(
        yield* Layer.build(
          Transcripts.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql))),
        ),
        Transcripts,
      )

      assert.isTrue(yield* transcripts.isWaiting("waiting-thread"))
      assert.isFalse(yield* transcripts.isWaiting("ended-thread"))
      assert.isFalse(yield* transcripts.isWaiting("history-thread"))
      assert.deepStrictEqual([...(yield* transcripts.waitingNow).keys()], ["waiting-thread"])
    }).pipe(Effect.scoped),
)

it.effect(
  "stops listing a Thread as waiting once Glass ends the Turn and expires the request",
  () =>
    Effect.gen(function* () {
      const sqlite = yield* Layer.build(
        SqliteMigrator.layer({ loader: migrationLoader }).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
        ),
      )

      const sql = Context.get(sqlite, SqlClient.SqlClient)

      yield* insertThread(sql, "agent-1")
      yield* sql`
      INSERT INTO thread_turn (id, thread_id, message, sent_at, phase)
      VALUES ('turn-1', 'agent-1', 'Ask', '2026-11-20T00:00:00.000Z', 'sent')
    `
      yield* sql`
      INSERT INTO thread_turn_part (turn_id, position, part)
      VALUES ('turn-1', 0, ${waitingQuestion})
    `

      const transcripts = Context.get(
        yield* Layer.build(
          Transcripts.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql))),
        ),
        Transcripts,
      )

      assert.isTrue(yield* transcripts.isWaiting("agent-1"))

      yield* transcripts.advance("agent-1", "turn-1", { type: "glassRestarted" })

      const [turn] = (yield* transcripts.read("agent-1")).turns
      assert.deepStrictEqual(turn?.ended?.ending, TurnInterrupted.make({}))
      assert.equal(turn?.parts.find(isRequestPart)?.status, "expired")
      assert.isFalse(yield* transcripts.isWaiting("agent-1"))
    }).pipe(Effect.scoped),
)

it.effect(
  "merges consecutive PartAppended deltas into one SQLite part update without querying thread_turn",
  () =>
    Effect.gen(function* () {
      const statements: Array<string> = []

      const sqlite = yield* Layer.build(
        SqliteMigrator.layer({ loader: migrationLoader }).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
        ),
      )

      const inner = Context.get(sqlite, SqlClient.SqlClient)

      const counting = Object.assign((strings: TemplateStringsArray, ...args: Array<unknown>) => {
        const query = inner(strings, ...args)
        const [text] = query.compile()
        statements.push(text)

        return query
      }, inner)

      const services = yield* Layer.build(
        Transcripts.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, counting))),
      )

      const transcripts = Context.get(services, Transcripts)

      yield* inner`INSERT INTO thread ${inner.insert({
        id: "agent-1",
        name: "agent-1",
        owner: "glass-demo",
        repo: "greeter",
        base_branch: "main",
        harness: "pi",
        folder: "agent-1",
        created_at: "2026-11-20T00:00:00.000Z",
      })}`
      yield* transcripts.startOrQueue("agent-1", {
        message: "Stream it",
        images: [],
        context: null,
      })
      const turnId = (yield* transcripts.runningTurn("agent-1")) ?? ""
      yield* transcripts.save("agent-1", [
        PartSet.make({ turnId, index: 0, part: TextPart.make({ text: "" }) }),
      ])

      const pull = yield* Stream.toPull(transcripts.watch("agent-1"))
      yield* pull
      statements.length = 0

      yield* transcripts.save(
        "agent-1",
        [
          PartAppended.make({ turnId, index: 0, text: "Hel" }),
          PartAppended.make({ turnId, index: 0, text: "lo" }),
          PartAppended.make({ turnId, index: 0, text: ", world!" }),
        ],
        { host: "host-1", through: 42 },
      )

      const saveStatements = [...statements]
      const live = yield* pull
      assert.deepStrictEqual(live, [PartAppended.make({ turnId, index: 0, text: "Hello, world!" })])
      assert.equal(textOf(yield* transcripts.read("agent-1"), turnId), "Hello, world!")

      const [threadRow] = yield* inner<{
        readonly journalHost: string | null
        readonly journalSaved: number
      }>`SELECT journal_host AS journalHost, journal_saved AS journalSaved FROM thread WHERE id = 'agent-1'`

      assert.deepStrictEqual(threadRow, { journalHost: "host-1", journalSaved: 42 })

      assert.lengthOf(
        saveStatements.filter((text) => text.includes("UPDATE thread_turn_part")),
        1,
      )
      assert.lengthOf(
        saveStatements.filter((text) => text.includes("UPDATE thread SET journal_host")),
        1,
      )
      assert.lengthOf(
        saveStatements.filter((text) => text.trimStart().startsWith("SELECT")),
        0,
      )
    }).pipe(Effect.scoped),
)

it.effect("ignores PartAppended deltas for a Turn that already failed", () =>
  Effect.gen(function* () {
    const transcripts = yield* Transcripts
    const at = yield* DateTime.now

    yield* transcripts.startOrQueue("agent-1", { message: "Fail", images: [], context: null })
    const turnId = (yield* transcripts.runningTurn("agent-1")) ?? ""
    yield* transcripts.save("agent-1", [
      PartSet.make({ turnId, index: 0, part: TextPart.make({ text: "Before" }) }),
      TurnEnded.make({
        turnId,
        ended: { at, ending: TurnFailed.make({ reason: "stopped" }) },
      }),
    ])

    const pull = yield* Stream.toPull(transcripts.watch("agent-1"))
    yield* pull

    yield* transcripts.save("agent-1", [
      PartAppended.make({ turnId, index: 0, text: " after failure" }),
    ])

    assert.equal(textOf(yield* transcripts.read("agent-1"), turnId), "Before")
  }).pipe(Effect.scoped, Effect.provide(transcriptsLayer)),
)

it.effect("preserves journal_saved and replays buffered PartAppended deltas after a drop", () =>
  Effect.gen(function* () {
    const sqlite = yield* Layer.build(
      SqliteMigrator.layer({ loader: migrationLoader }).pipe(
        Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
      ),
    )

    const sql = Context.get(sqlite, SqlClient.SqlClient)

    const services = yield* Layer.build(
      Transcripts.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql))),
    )

    const transcripts = Context.get(services, Transcripts)
    const at = yield* DateTime.now

    yield* sql`INSERT INTO thread ${sql.insert({
      id: "agent-1",
      name: "agent-1",
      owner: "glass-demo",
      repo: "greeter",
      base_branch: "main",
      harness: "pi",
      folder: "agent-1",
      created_at: "2026-11-20T00:00:00.000Z",
    })}`
    yield* transcripts.startOrQueue("agent-1", {
      message: "Stream it",
      images: [],
      context: null,
    })
    const turnId = (yield* transcripts.runningTurn("agent-1")) ?? ""
    yield* transcripts.save("agent-1", [
      PartSet.make({ turnId, index: 0, part: TextPart.make({ text: "" }) }),
    ])

    const savedByThread = sql<{ readonly id: string; readonly saved: number }>`
      SELECT id, journal_saved AS saved FROM thread WHERE journal_host = 'host-1'
    `.pipe(
      Effect.map((rows) => new Map(rows.map(({ id, saved }) => [id, saved]))),
      Effect.orDie,
    )

    const incoming = yield* Queue.unbounded<
      JournalEntry,
      RpcClientError.RpcClientError | Cause.Done
    >()

    const acks = yield* Queue.unbounded<number>()

    const first = yield* followJournal(
      transcripts.save,
      {
        position: { host: "host-1", saved: 0 },
        stream: Stream.fromQueue(incoming),
        acknowledge: (through) => Queue.offer(acks, through).pipe(Effect.asVoid),
      },
      savedByThread,
    ).pipe(Effect.forkChild)

    assert.equal(yield* Queue.take(acks), 0)

    const delta = (sequence: number, text: string): JournalEntry => ({
      threadId: "agent-1",
      sequence,
      event: PartAppended.make({ turnId, index: 0, text }),
    })

    yield* Queue.offer(incoming, delta(1, "Hel"))
    yield* Queue.offer(incoming, delta(2, "lo"))
    yield* TestClock.adjust(JOURNAL_APPEND_WINDOW)

    assert.equal(yield* Queue.take(acks), 2)
    assert.equal(textOf(yield* transcripts.read("agent-1"), turnId), "Hello")
    assert.equal((yield* savedByThread).get("agent-1"), 2)

    yield* Queue.offer(incoming, delta(3, ", "))
    yield* Queue.offer(incoming, delta(4, "world"))
    yield* TestClock.adjust(Duration.millis(10))

    const disconnected = new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1001, closeReason: "Lost host" }),
    })

    yield* Queue.fail(incoming, disconnected)
    assert.equal(yield* Fiber.join(first).pipe(Effect.flip), disconnected)

    assert.equal((yield* savedByThread).get("agent-1"), 2)
    assert.equal(textOf(yield* transcripts.read("agent-1"), turnId), "Hello")

    const replayed: ReadonlyArray<JournalEntry> = [
      delta(1, "Hel"),
      delta(2, "lo"),
      delta(3, ", "),
      delta(4, "world"),
      {
        threadId: "agent-1",
        sequence: 5,
        event: TurnEnded.make({ turnId, ended: { at, ending: TurnDone.make({}) } }),
      },
    ]

    const replayAcks = yield* Queue.unbounded<number>()
    const reconnected = yield* Queue.unbounded<JournalEntry, Cause.Done>()

    const second = yield* followJournal(
      transcripts.save,
      {
        position: { host: "host-1", saved: 0 },
        stream: Stream.fromQueue(reconnected),
        acknowledge: (through) => Queue.offer(replayAcks, through).pipe(Effect.asVoid),
      },
      savedByThread,
    ).pipe(Effect.forkChild)

    assert.equal(yield* Queue.take(replayAcks), 0)

    for (const item of replayed) yield* Queue.offer(reconnected, item)

    assert.equal(yield* Queue.take(replayAcks), 5)
    assert.equal((yield* savedByThread).get("agent-1"), 5)

    const transcript = yield* transcripts.read("agent-1")
    assert.equal(textOf(transcript, turnId), "Hello, world")
    assert.deepStrictEqual(transcript.turns[0]?.ended?.ending, TurnDone.make({}))

    yield* Fiber.interrupt(second)
  }).pipe(Effect.scoped),
)
