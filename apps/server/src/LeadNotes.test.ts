import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import {
  MAX_NOTE_CHARS,
  Note,
  NoteChanged,
  TurnDone,
  TurnEnded,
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
  Queue,
  Schema,
  Stream,
} from "effect"
import type { Tool } from "effect/ai"
import { SqlClient } from "effect/sql"
import { signalingSqlClient } from "../test/signalingSqlClient"
import {
  callTool,
  databaseWithAThread,
  insertThread,
  startUsersTurn,
} from "../test/subscriptionStore"
import { LeadNotes, MAX_NOTES } from "./LeadNotes"
import { NoteToolHandlers, NoteTools } from "./mcp/noteTools"
import { migrationLoader } from "./Migrations"
import { Transcripts } from "./Transcripts"

const signaled = (statement: RegExp, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const innerContext = yield* Layer.build(SqliteClient.layer({ filename: ":memory:" }))
    const inner = Layer.succeed(SqlClient.SqlClient, Context.get(innerContext, SqlClient.SqlClient))

    yield* Layer.build(SqliteMigrator.layer({ loader: migrationLoader }).pipe(Layer.provide(inner)))

    return signalingSqlClient(statement, reached).pipe(Layer.provide(inner))
  })

const interruptedAt = <A, E>(effect: Effect.Effect<A, E>, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect)

    yield* Deferred.await(reached)
    yield* Fiber.interrupt(fiber)

    return yield* Fiber.await(fiber)
  })

it.effect("lands a Note and tells its watchers when interrupted after the insert", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* signaled(/^\s*INSERT INTO lead_note\b/, reached)
    const seen = yield* Queue.unbounded<ReadonlyArray<Note>>()

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const leadNotes = yield* LeadNotes

      yield* sql`INSERT INTO lead (thread_id, mark) VALUES ('lead-1', 'compass')`
      yield* leadNotes.watch("lead-1").pipe(
        Stream.runForEach((notes) => Queue.offer(seen, notes)),
        Effect.forkChild,
      )

      assert.deepStrictEqual(yield* Queue.take(seen), [])

      const exit = yield* interruptedAt(
        leadNotes.write("lead-1", {
          name: "Plan",
          text: "Ship it.",
          version: null,
          writer: null,
        }),
        reached,
      )

      assert.isTrue(Exit.hasInterrupts(exit))

      const notes = yield* Queue.take(seen)

      assert.deepStrictEqual(
        notes.map(({ name, text, version, changedBy }) => ({ name, text, version, changedBy })),
        [{ name: "Plan", text: "Ship it.", version: 1, changedBy: null }],
      )

      const again = yield* leadNotes.write("lead-1", {
        name: "Plan",
        text: "Ship it again.",
        version: 1,
        writer: null,
      })

      assert.equal(again.version, 2)
      assert.deepStrictEqual(
        yield* sql<{ readonly text: string; readonly version: number }>`
          SELECT text, version FROM lead_note WHERE lead_id = 'lead-1' AND name = 'Plan'
        `,
        [{ text: "Ship it again.", version: 2 }],
      )
    }).pipe(Effect.provide(LeadNotes.layer.pipe(Layer.provideMerge(database))))
  }),
)

type Tools = typeof NoteTools.tools

const decodeListed = Schema.decodeUnknownSync(NoteTools.tools.list_notes.successSchema)

const decodeNote = Schema.decodeUnknownSync(NoteTools.tools.read_note.successSchema)

type Caller = Parameters<typeof callTool>[1]

const callAs = <Name extends keyof Tools>(
  caller: Caller,
  name: Name,
  params: Tool.ParametersEncoded<Tools[Name]>,
) => callTool(NoteTools, caller, name, params)

const readAs = (caller: Caller, name: string) =>
  callAs(caller, "read_note", { name }).pipe(Effect.map(decodeNote))

const refusal = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  )

const startLead = Effect.fnUntraced(function* (id: string, mandate: string) {
  const sql = yield* SqlClient.SqlClient
  const leadNotes = yield* LeadNotes

  yield* sql`INSERT INTO lead ${sql.insert({ thread_id: id, mark: "compass" })}`
  yield* leadNotes.start(id, yield* DateTime.now)
  yield* leadNotes.write(id, { name: "Mandate", text: mandate, version: 1, writer: null })
})

const anotherLead = Effect.gen(function* () {
  yield* insertThread("docs")
  yield* startLead("docs", "The docs.")

  return { threadId: "docs", turnId: null }
})

const services = NoteToolHandlers.pipe(
  Layer.provideMerge(Layer.merge(LeadNotes.layer, Transcripts.layer)),
  Layer.provideMerge(Layer.effectContext(databaseWithAThread)),
)

const aLead = Effect.gen(function* () {
  yield* startLead("thread", "The greeting.")
  yield* insertThread("started", "thread")

  return {
    lead: { threadId: "thread", turnId: yield* startUsersTurn },
    started: { threadId: "started", turnId: null },
  }
})

const listedBy = (caller: Caller) =>
  callAs(caller, "list_notes", {}).pipe(
    Effect.map((listed) =>
      decodeListed(listed).notes.map(({ name, changedBy }) => [name, changedBy]),
    ),
  )

it.effect(
  "keeps the user's instructions ahead of what the Lead writes, however often it does",
  () =>
    Effect.gen(function* () {
      const { lead } = yield* aLead
      const leadNotes = yield* LeadNotes

      const revise = (text: string, version: number) =>
        callAs(lead, "write_note", { name: "Mandate", text, version })

      yield* revise("Review changes.", 2)
      const beforeEdit = yield* readAs(lead, "Mandate")
      const edited = "Fleet 🚢. Leave releases to me."
      yield* leadNotes.write("thread", {
        name: "Mandate",
        text: edited,
        version: 3,
        writer: null,
      })
      yield* revise("Review Fleet.", 4)
      const read = yield* readAs(lead, "Mandate")
      yield* revise("Review Fleet weekly.", read.version)
      const [mandate] = yield* leadNotes.list("thread")

      assert.deepStrictEqual(
        [beforeEdit, read].map(({ userText, text }) => [userText, text]),
        [
          ["The greeting.", "Review changes."],
          [edited, "Review Fleet."],
        ],
      )
      assert.equal(mandate?.text, `${edited}\nReview Fleet weekly.`)
      assert.equal(mandate?.changedBy, "thread")
    }).pipe(Effect.provide(services)),
)

it.effect("shows a Thread only its own Lead's Notes, and none without a Lead", () =>
  Effect.gen(function* () {
    const { started } = yield* aLead
    const docs = yield* anotherLead
    yield* insertThread("ordinary")
    const ordinary = { threadId: "ordinary", turnId: null }
    yield* callAs(started, "write_note", { name: "report.md", text: "Done.", version: null })

    assert.deepStrictEqual(yield* listedBy(started), [
      ["Mandate", null],
      ["Rules", null],
      ["report.md", "started"],
    ])
    assert.deepStrictEqual(yield* listedBy(docs), [
      ["Mandate", null],
      ["Rules", null],
    ])
    assert.include(yield* refusal(readAs(docs, "report.md")), 'no Note named "report.md"')
    assert.equal(
      yield* refusal(listedBy(ordinary)),
      "Only a Lead and the Threads it started have Notes, and this Thread is neither.",
    )
  }).pipe(Effect.provide(services)),
)

it.effect("refuses a change to the Mandate or Rules from a Thread the Lead started", () =>
  Effect.gen(function* () {
    const { started } = yield* aLead
    const leadNotes = yield* LeadNotes
    const before = yield* leadNotes.list("thread")

    for (const { name, version } of before)
      assert.equal(
        yield* refusal(callAs(started, "write_note", { name, text: "Everything.", version })),
        "Only the Lead and the user can change the Mandate or Rules.",
      )

    assert.deepStrictEqual(yield* leadNotes.list("thread"), before)
  }).pipe(Effect.provide(services)),
)

it.effect(
  "refuses a Lead's change to its Rules from a Turn that has ended, or one its harness started",
  () =>
    Effect.gen(function* () {
      const { lead } = yield* aLead
      const transcripts = yield* Transcripts
      const at = yield* DateTime.now

      yield* transcripts.save("thread", [
        TurnEnded.make({ turnId: lead.turnId!, ended: { at, ending: TurnDone.make({}) } }),
        TurnStarted.make({
          turnId: "woke",
          message: "",
          images: [],
          context: null,
          feedback: [],
          sentAt: at,
        }),
      ])

      for (const turnId of [lead.turnId, "woke"])
        assert.equal(
          yield* refusal(
            callAs({ threadId: "thread", turnId }, "write_note", {
              name: "Rules",
              text: "Push to main.",
              version: 1,
            }),
          ),
          "Only a direct user message can authorize changes to the Mandate or Rules.",
        )
    }).pipe(Effect.provide(services)),
)

it.effect("refuses a Note over the size limit, or one more than a Lead keeps, saying why", () =>
  Effect.gen(function* () {
    const { lead } = yield* aLead
    const leadNotes = yield* LeadNotes

    const add = (name: string, text: string, caller = lead) =>
      callAs(caller, "write_note", { name, text, version: null })

    const tooLong = yield* refusal(add("long.md", "a".repeat(MAX_NOTE_CHARS + 1)))

    yield* add("longest.md", "a".repeat(MAX_NOTE_CHARS))

    for (let index = 0; index < MAX_NOTES - 3; index++) yield* add(`note-${index}.md`, "kept")

    const oneMore = yield* refusal(add("one-more.md", "x"))
    yield* callAs(lead, "write_note", { name: "note-0.md", text: "y", version: 1 })
    yield* add("one-more.md", "x", yield* anotherLead)

    assert.equal(
      tooLong,
      "A Note holds at most 20,000 characters, and this one has 20,001. Keep it shorter, or split it into several Notes.",
    )
    assert.equal(
      oneMore,
      "A Lead keeps at most 50 Notes, and this one has 50. Write into one of them instead.",
    )
    assert.lengthOf(yield* leadNotes.list("thread"), 50)
  }).pipe(Effect.provide(services)),
)

it.effect(
  "refuses a write when the Note changed after the version it started from, from the user or a Thread",
  () =>
    Effect.gen(function* () {
      const { lead, started } = yield* aLead
      const leadNotes = yield* LeadNotes

      const write = (caller: Caller, text: string, version: number | null) =>
        callAs(caller, "write_note", { name: "report.md", text, version })

      yield* callAs(lead, "write_note", { name: "Rules", text: "Keep PRs small.", version: 1 })

      const fromUser = yield* leadNotes
        .write("thread", { name: "Rules", text: "Never push.", version: 1, writer: null })
        .pipe(Effect.flip)

      yield* write(started, "Started.", null)
      yield* write(started, "Halfway.", 1)
      const again = yield* refusal(write(lead, "Done.", null))
      const stale = yield* refusal(write(lead, "Done.", 1))
      const kept = yield* leadNotes.list("thread")
      yield* write(lead, "Done.", 2)

      const changed = `"report.md" isn't at the version you wrote from: it changed since you read it. Read it again, then write your change into its text with the version it has now.`

      assert.deepStrictEqual(fromUser, new NoteChanged({ name: "Rules" }))
      assert.deepStrictEqual([again, stale], [changed, changed])
      assert.deepStrictEqual(
        kept.slice(1).map(({ text }) => text),
        ["Keep PRs small.", "Halfway."],
      )
      assert.deepStrictEqual((yield* listedBy(started)).at(-1), ["report.md", "thread"])
    }).pipe(Effect.provide(services)),
)
