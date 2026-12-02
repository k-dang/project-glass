import { assert, describe, it } from "@effect/vitest"
import {
  Issue,
  localPlace,
  MAX_NOTE_CHARS,
  Note,
  NoteChanged,
  SandboxPlace,
  type ThreadPlace,
  type Turn,
} from "@glass/contracts"
import { Effect, Option, Predicate, Schema, Stream } from "effect"
import { MAX_NOTES } from "../LeadNotes"
import {
  calledBy,
  callsIn,
  callsSettled,
  createdBy,
  glassCall,
  repository,
  settled,
  threadsFixture,
} from "../../test/threadsFixture"

type Fixture = Effect.Success<typeof threadsFixture>

const asked = (message: string, place: ThreadPlace, issue: number) => ({
  repository: { owner: repository.owner, repo: repository.repo },
  baseBranch: "main",
  place,
  harness: "pi",
  model: null,
  effort: null,
  message,
  issue,
})

const inSandbox = SandboxPlace.make({ providerId: "fake" })

const decodeIssue = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ issue: Issue })))

const decodeListed = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      notes: Schema.Array(Schema.Struct({ name: Schema.String, changedBy: Note.fields.changedBy })),
    }),
  ),
)

const decodeNote = Schema.decodeUnknownSync(Schema.fromJsonString(Note))

const call = Effect.fnUntraced(function* (
  f: Fixture,
  threadId: string,
  name: string,
  args: Schema.JsonObject,
) {
  const message = glassCall(name, args)
  yield* f.send(threadId, message)

  const turns = yield* f.transcript(
    threadId,
    (all) =>
      all.some((turn) => turn.message === message) && all.every(({ ended }) => ended !== null),
  )

  return calledBy(turns.findLast((turn) => turn.message === message))
})

const startFor = Effect.fnUntraced(function* (
  f: Fixture,
  leadId: string,
  message: string,
  place: ThreadPlace = localPlace,
) {
  const filed = yield* call(f, leadId, "file_issue", {
    title: "Do the work",
    description: "Work the user asked for.",
  })

  const { number } = decodeIssue(filed.text).issue
  const { text } = yield* call(f, leadId, "create_thread", asked(message, place, number))
  const thread = createdBy(text)
  yield* f.transcript(thread.id, settled(1))

  return thread
})

const listed = (f: Fixture, threadId: string) =>
  call(f, threadId, "list_notes", {}).pipe(
    Effect.map(({ text }) =>
      decodeListed(text).notes.map(({ name, changedBy }) => [name, changedBy]),
    ),
  )

const userNotes = (f: Fixture, leadId: string) =>
  f.client.WatchNotes({ threadId: leadId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow))

const promptsIn = (turn: Turn | undefined) =>
  turn?.parts.flatMap((part) =>
    Predicate.isTagged(part, "Text") && part.text.includes("<glass_notes>") ? [part.text] : [],
  ) ?? []

describe("A Lead's Notes", () => {
  it.live(
    "are listed, read and written by the Lead and the Threads it started, on this device and in a Sandbox",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        yield* call(f, lead.id, "write_note", {
          name: "Rules",
          text: "Keep PRs small.",
          version: 1,
        })

        const local = yield* startFor(
          f,
          lead.id,
          glassCall("write_note", {
            name: "local.md",
            text: "Renamed the greeting.",
            version: null,
          }),
        )

        const sandboxed = yield* startFor(
          f,
          lead.id,
          glassCall("write_note", {
            name: "sandbox.md",
            text: "Tested the greeting.",
            version: null,
          }),
          inSandbox,
        )

        const fromSandbox = yield* call(f, sandboxed.id, "read_note", { name: "local.md" })
        const fromHere = yield* call(f, local.id, "read_note", { name: "sandbox.md" })

        assert.equal(decodeNote(fromSandbox.text).text, "Renamed the greeting.")
        assert.equal(decodeNote(fromHere.text).changedBy, sandboxed.id)
        assert.deepStrictEqual(yield* listed(f, sandboxed.id), [
          ["Mandate", null],
          ["Rules", lead.id],
          ["local.md", local.id],
          ["sandbox.md", sandboxed.id],
        ])
      }),
  )

  it.live("refuse a Thread with no Lead, and keep a Thread to its own Lead's", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const greeter = yield* f.startLead("The greeting.")
      const docs = yield* f.startLead("The docs.")

      const ordinary = yield* f.start(glassCall("list_notes", {}))
      const [refused] = callsIn(yield* f.transcript(ordinary.id, callsSettled(1)))

      const writer = yield* startFor(
        f,
        greeter.id,
        glassCall("write_note", { name: "report.md", text: "Done.", version: null }),
      )

      assert.deepStrictEqual(calledBy(refused), {
        status: "failed",
        text: "Only a Lead and the Threads it started have Notes, and this Thread is neither.",
      })
      assert.deepStrictEqual(yield* listed(f, docs.id), [
        ["Mandate", null],
        ["Rules", null],
      ])
      assert.deepStrictEqual((yield* listed(f, greeter.id)).at(-1), ["report.md", writer.id])
    }),
  )

  it.live("let the Lead and its Threads read the Mandate but not change it", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const change = { name: "Mandate", text: "Everything.", version: 1 }

      const thread = yield* startFor(f, lead.id, glassCall("write_note", change))
      const [byThread] = callsIn(yield* f.transcript(thread.id, settled(1)))
      const byLead = yield* call(f, lead.id, "write_note", change)
      const read = yield* call(f, thread.id, "read_note", { name: "Mandate" })

      const refused = {
        status: "failed",
        text: "The Mandate is the user's: you can read it but not change it. Ask the user if it should change.",
      }

      assert.deepStrictEqual([calledBy(byThread), byLead], [refused, refused])
      assert.equal(decodeNote(read.text).text, "The greeting.")
    }),
  )

  it.live(
    "reach a Thread the Lead starts in its first message, the Rules with how to read the Notes",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        yield* call(f, lead.id, "write_note", {
          name: "Rules",
          text: "Never push to main.",
          version: 1,
        })

        const thread = yield* startFor(f, lead.id, "Rename the greeting")
        yield* f.send(thread.id, "Again")
        const [first, second] = yield* f.transcript(thread.id, settled(2))

        const [given] = promptsIn(first)
        assert.include(given, "Never push to main.")
        assert.include(given, "list_notes")
        assert.deepStrictEqual(promptsIn(second), [])
      }),
  )

  it.live("refuse a Note over the size limit, or one more than a Lead keeps, saying why", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")

      const tooLong = yield* call(f, lead.id, "write_note", {
        name: "long.md",
        text: "a".repeat(MAX_NOTE_CHARS + 1),
        version: null,
      })

      yield* Effect.forEach(
        Array.from({ length: MAX_NOTES - 2 }, (_, index) => `note-${index}.md`),
        (name) => f.client.WriteNote({ threadId: lead.id, name, text: "kept", version: null }),
        { discard: true },
      )

      const oneMore = yield* call(f, lead.id, "write_note", {
        name: "one-more.md",
        text: "x",
        version: null,
      })

      const rewritten = yield* call(f, lead.id, "write_note", {
        name: "note-0.md",
        text: "y",
        version: 1,
      })

      assert.deepStrictEqual(
        [tooLong, oneMore],
        [
          {
            status: "failed",
            text: "A Note holds at most 20,000 characters, and this one has 20,001. Keep it shorter, or split it into several Notes.",
          },
          {
            status: "failed",
            text: "A Lead keeps at most 50 Notes, and this one has 50. Write into one of them instead.",
          },
        ],
      )
      assert.equal(rewritten.status, "done")
      assert.lengthOf(yield* userNotes(f, lead.id), 50)
    }),
  )
})

describe("A write to a Lead's Note", () => {
  it.live("is refused when the Note changed after the version it started from", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const [, rules] = yield* userNotes(f, lead.id)

      yield* call(f, lead.id, "write_note", {
        name: "Rules",
        text: "Keep PRs small.",
        version: rules!.version,
      })

      const refused = yield* f.client
        .WriteNote({
          threadId: lead.id,
          name: "Rules",
          text: "Never push to main.",
          version: rules!.version,
        })
        .pipe(Effect.flip)

      assert.deepStrictEqual(refused, new NoteChanged({ name: "Rules" }))
      assert.equal((yield* userNotes(f, lead.id))[1]?.text, "Keep PRs small.")
    }),
  )

  it.live("from a Thread is refused when another Thread changed the Note since it read it", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const first = { name: "report.md", text: "Started.", version: null }

      const thread = yield* startFor(f, lead.id, glassCall("write_note", first))
      yield* call(f, thread.id, "write_note", { ...first, text: "Halfway.", version: 1 })
      const again = yield* call(f, lead.id, "write_note", { ...first, text: "Done." })
      const stale = yield* call(f, lead.id, "write_note", { ...first, text: "Done.", version: 1 })
      const current = yield* call(f, lead.id, "write_note", { ...first, text: "Done.", version: 2 })

      assert.deepStrictEqual(
        [again, stale],
        [
          {
            status: "failed",
            text: `"report.md" isn't at the version you wrote from: it changed since you read it. Read it again, then write your change into its text with the version it has now.`,
          },
          {
            status: "failed",
            text: `"report.md" isn't at the version you wrote from: it changed since you read it. Read it again, then write your change into its text with the version it has now.`,
          },
        ],
      )
      assert.equal(current.status, "done")
      assert.deepStrictEqual((yield* listed(f, thread.id)).at(-1), ["report.md", lead.id])
    }),
  )
})
