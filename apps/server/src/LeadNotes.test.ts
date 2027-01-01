import { assert, it } from "@effect/vitest"
import {
  localPlace,
  MAX_NOTE_CHARS,
  Note,
  NoteChanged,
  Thread,
  ThreadError,
  TurnDone,
  TurnEnded,
  TurnStarted,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Exit, Layer, Queue, Schema, Stream } from "effect"
import type { Tool } from "effect/ai"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { interruptedAt, signaled } from "../test/signalingSqlClient"
import {
  callTool,
  databaseWithAThread,
  insertThread,
  startUsersTurn,
} from "../test/subscriptionStore"
import { LeadNotes, MAX_NOTES } from "./LeadNotes"
import { NoteToolHandlers, NoteTools } from "./mcp/noteTools"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

it.effect("lands a Note and tells its watchers when interrupted after the insert", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* signaled("INSERT INTO lead_note", reached)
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

const threads = Layer.mock(Threads)({
  leadOf: (threadId) => Effect.succeedSome(threadId === "started" ? "thread" : threadId),
  findLead: (threadId) =>
    threadId === "started"
      ? Effect.fail(new ThreadError({ message: "This Thread isn't a Lead." }))
      : Effect.map(
          DateTime.now,
          (createdAt) =>
            new Thread({
              id: threadId,
              name: threadId,
              place: localPlace,
              checkout: null,
              branch: null,
              harness: "pi",
              model: null,
              effort: null,
              permissionMode: null,
              localSkills: false,
              createdAt,
              sandbox: null,
            }),
        ),
})

const services = NoteToolHandlers.pipe(
  Layer.provide(threads),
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

it.effect("shows a Thread only its own Lead's Notes", () =>
  Effect.gen(function* () {
    const { started } = yield* aLead
    const docs = yield* anotherLead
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
      "A Lead keeps at most 50 Notes, and this one has 50. Write into one of them instead, or have the Lead delete one nothing needs.",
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

it.effect("lets only the Lead delete a Note, and nobody the Mandate or Rules", () =>
  Effect.gen(function* () {
    const { lead, started } = yield* aLead
    const leadNotes = yield* LeadNotes
    yield* callAs(started, "write_note", { name: "report.md", text: "Done.", version: null })
    const before = yield* leadNotes.list("thread")

    assert.equal(
      yield* refusal(callAs(started, "delete_note", { name: "report.md", version: 1 })),
      "Only the Lead can delete its Notes, and you aren't it.",
    )

    for (const { name, version } of before.slice(0, 2))
      for (const by of ["user", "lead"] as const)
        assert.equal(
          yield* refusal(leadNotes.delete("thread", { name, version, by })),
          "The Mandate and the Rules can't be deleted.",
        )

    assert.deepStrictEqual(yield* leadNotes.list("thread"), before)
    yield* callAs(lead, "delete_note", { name: "report.md", version: 1 })
    assert.deepStrictEqual(yield* leadNotes.list("thread"), before.slice(0, 2))
  }).pipe(Effect.provide(services)),
)

it.effect("leaves a Note the user last edited for the user to delete", () =>
  Effect.gen(function* () {
    const { lead } = yield* aLead
    const leadNotes = yield* LeadNotes
    const note = { name: "plan.md", version: 2 }
    yield* callAs(lead, "write_note", { name: note.name, text: "Ship it.", version: null })
    yield* leadNotes.write("thread", { ...note, text: "Not yet.", version: 1, writer: null })

    assert.equal(
      yield* refusal(callAs(lead, "delete_note", note)),
      'The user last edited "plan.md". Ask them to delete it in Notes.',
    )

    yield* leadNotes.delete("thread", { ...note, by: "user" })
    assert.lengthOf(yield* leadNotes.list("thread"), 2)
  }).pipe(Effect.provide(services)),
)

it.effect("refuses to delete or write from a version read before a change or a deletion", () =>
  Effect.gen(function* () {
    const { lead, started } = yield* aLead
    const leadNotes = yield* LeadNotes
    const name = "plan.md"

    const write = (text: string, version: number | null) =>
      callAs(started, "write_note", { name, text, version })

    const remove = (version: number) => callAs(lead, "delete_note", { name, version })

    yield* write("First.", null)
    yield* write("Second.", 1)
    const changed = yield* refusal(remove(1))
    yield* remove(2)
    const gone = yield* refusal(write("Third.", 2))

    yield* TestClock.adjust("1 second")
    yield* write("New.", null)
    yield* refusal(write("Third.", 1))
    yield* refusal(remove(1))

    assert.equal(
      changed,
      '"plan.md" changed after you read it. Read it again before you delete it.',
    )
    assert.equal(
      gone,
      `"plan.md" was deleted after you read it. Add it as a new Note if it's still needed.`,
    )
    assert.equal(yield* leadNotes.text("thread", name), "New.")
  }).pipe(Effect.provide(services)),
)
