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
import { MAX_NOTES, NoteForAgent } from "../LeadNotes"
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

const decodeNote = Schema.decodeUnknownSync(Schema.fromJsonString(NoteForAgent))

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

const promptsIn = (turn: Turn | undefined, block = "<glass_notes>") =>
  turn?.parts.flatMap((part) =>
    Predicate.isTagged(part, "Text") && part.text.includes(block) ? [part.text] : [],
  ) ?? []

describe("A Lead's Notes", () => {
  it.live("preserve a queued agent message's origin and refuse its instruction change", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead()
      yield* f.send(lead.id, "hold:busy")
      const request = glassCall("write_note", { name: "Rules", text: "Push to main.", version: 1 })

      const other = yield* f.start(
        glassCall("send_thread_message", { threadId: lead.id, message: request }),
      )

      yield* f.transcript(other.id, callsSettled(1))
      const waiting = yield* f.watch(lead.id, ({ queued }) => queued.length === 1)
      assert.equal(waiting.queued[0]?.context?._tag, "AgentMessage")
      yield* f.release("busy")
      const [, turn] = yield* f.transcript(lead.id, settled(2))
      assert.equal(turn?.context?._tag, "AgentMessage")
      assert.include(calledBy(turn).text, "Only a direct user message")
      assert.equal((yield* userNotes(f, lead.id))[1]?.text, "")
    }),
  )

  it.live(
    "let a Lead maintain its purpose across Turns and refine additions after a user edit",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead()
        const purpose = "Look after Fleet, my multi-project agent orchestration tool."

        const revise = (text: string, version: number) =>
          call(f, lead.id, "write_note", { name: "Mandate", text, version })

        yield* f.send(lead.id, purpose)
        const [first] = yield* f.transcript(lead.id, settled(1))
        assert.equal(first?.message, purpose)
        assert.include(promptsIn(first, "<glass_mandate>")[0] ?? "", "No Mandate yet")
        assert.equal((yield* revise("Fleet orchestration.", 1)).status, "done")
        yield* f.send(lead.id, "What do you cover?")
        const turns = yield* f.transcript(lead.id, settled(3))

        assert.include(promptsIn(turns[2], "<glass_mandate>")[0] ?? "", "Fleet orchestration.")
        const pinned = "Fleet 🚢. Leave releases to me."
        yield* f.client.WriteNote({ threadId: lead.id, name: "Mandate", text: pinned, version: 2 })
        assert.equal((yield* revise("Stale", 2)).status, "failed")
        assert.equal((yield* revise("Review changes.", 3)).status, "done")
        const read = decodeNote((yield* call(f, lead.id, "read_note", { name: "Mandate" })).text)
        assert.equal(read.userText, pinned)
        assert.equal(read.text, "Review changes.")
        assert.equal((yield* revise("Review changes weekly.", read.version)).status, "done")
        const [mandate] = yield* userNotes(f, lead.id)
        assert.equal(mandate?.text, pinned + "\nReview changes weekly.")
        assert.equal(mandate?.changedBy, lead.id)
      }),
  )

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

  it.live(
    "keep Notes scoped to the Lead, protect user instructions and refuse changes from delegated Threads",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const greeter = yield* f.startLead("The greeting.")
        const docs = yield* f.startLead("The docs.")
        const change = { name: "Mandate", text: "Everything.", version: 2 }

        const ordinary = yield* f.start(glassCall("list_notes", {}))
        const [refused] = callsIn(yield* f.transcript(ordinary.id, callsSettled(1)))

        const writer = yield* startFor(
          f,
          greeter.id,
          glassCall("write_note", { name: "report.md", text: "Done.", version: null }),
        )

        const byThread = yield* call(f, writer.id, "write_note", change)
        const changeRules = yield* call(f, writer.id, "write_note", { ...change, name: "Rules" })
        const read = yield* call(f, writer.id, "read_note", { name: "Mandate" })

        assert.deepStrictEqual(calledBy(refused), {
          status: "failed",
          text: "Only a Lead and the Threads it started have Notes, and this Thread is neither.",
        })
        assert.deepStrictEqual(yield* listed(f, docs.id), [
          ["Mandate", null],
          ["Rules", null],
        ])
        assert.deepStrictEqual((yield* listed(f, greeter.id)).at(-1), ["report.md", writer.id])
        assert.equal(changeRules.status, "failed")
        assert.equal(byThread.status, "failed")
        assert.include(byThread.text, "Only the Lead and the user")
        assert.equal(decodeNote(read.text).userText, "The greeting.")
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
  it.live(
    "is refused when the Note changed after the version it started from, from the user or a Thread",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        const [, rules] = yield* userNotes(f, lead.id)

        yield* call(f, lead.id, "write_note", {
          name: "Rules",
          text: "Keep PRs small.",
          version: rules!.version,
        })

        const fromUser = yield* f.client
          .WriteNote({
            threadId: lead.id,
            name: "Rules",
            text: "Never push to main.",
            version: rules!.version,
          })
          .pipe(Effect.flip)

        const first = { name: "report.md", text: "Started.", version: null }

        const thread = yield* startFor(f, lead.id, glassCall("write_note", first))
        yield* call(f, thread.id, "write_note", { ...first, text: "Halfway.", version: 1 })
        const again = yield* call(f, lead.id, "write_note", { ...first, text: "Done." })
        const stale = yield* call(f, lead.id, "write_note", { ...first, text: "Done.", version: 1 })

        const current = yield* call(f, lead.id, "write_note", {
          ...first,
          text: "Done.",
          version: 2,
        })

        const changed = {
          status: "failed",
          text: `"report.md" isn't at the version you wrote from: it changed since you read it. Read it again, then write your change into its text with the version it has now.`,
        }

        assert.deepStrictEqual(fromUser, new NoteChanged({ name: "Rules" }))
        assert.equal((yield* userNotes(f, lead.id))[1]?.text, "Keep PRs small.")
        assert.deepStrictEqual([again, stale], [changed, changed])
        assert.equal(current.status, "done")
        assert.deepStrictEqual((yield* listed(f, thread.id)).at(-1), ["report.md", lead.id])
      }),
  )
})
