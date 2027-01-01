import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import type { AgentHarness } from "@glass/contracts"
import { DateTime, Effect, Layer, Predicate } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { hostRecordPath } from "../src/agentHost/hostAddress"
import { migrationLoader } from "../src/Migrations"
import { Transcripts } from "../src/Transcripts"
import { wideEvents } from "../src/wideEvents"
import { seedScaledThreads } from "./demoScale"
import { glassTool } from "./demoScript"
import { glassToolReply } from "./demoThread"
import { restoreDemoSnapshot, saveDemoSnapshot } from "./demoSnapshot"
import { type FakeModelRequest, lastUserText } from "./fakeModelProvider"
import { isolatedHome } from "./harness"

const last = (messages: FakeModelRequest["messages"]) =>
  lastUserText({ model: "gpt-test", messages })

it("recognizes pi tool images without swallowing a prompt quoting the preamble", () => {
  const preamble = "Attached image(s) from tool result:"
  const prompt = `${preamble} explain this format`
  const question = { role: "user", content: prompt }
  const tool = { role: "tool", content: "(see attached image)", tool_call_id: "call-1" }

  const images = {
    role: "user",
    content: [
      { type: "text", text: preamble },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQ==" } },
    ],
  }

  assert.strictEqual(last([question, tool, images]), prompt)
  assert.strictEqual(last([question, images]), preamble)
  assert.strictEqual(last([question, tool, { role: "user", content: preamble }]), preamble)
})

it("resumes after an unmatched tool call using only results from the new ask", () => {
  const messages = [
    { role: "user", content: "call:old {}\ncall:unfinished {}" },
    { role: "tool", tool_call_id: "demo-glass-1", content: "stale" },
    { role: "user", content: "call:next {}" },
  ]

  const result = { role: "tool", tool_call_id: "demo-glass-3", content: "fresh" }

  assert.deepEqual(glassToolReply({ model: "gpt-test", messages }), [
    { toolCall: { id: result.tool_call_id, ...glassTool("next", {}) } },
  ])
  assert.deepEqual(glassToolReply({ model: "gpt-test", messages: [...messages, result] }), [
    { text: "The fake model saw: fresh" },
  ])
})

it.live("copies each scaled ending into independent histories without logging seeded Turns", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const transcripts = yield* Transcripts
    const logs: Array<string> = []
    const scale = { threads: 53, turns: 2, busy: 0, settled: 0, prs: 0, files: 0, heavy: 2 }

    yield* seedScaledThreads(scale, "demo").pipe(
      Effect.provide(wideEvents("backend", (line) => logs.push(line))),
    )
    assert.deepEqual(logs, [])

    const threads = yield* sql<{
      id: string
      harness: AgentHarness
    }>`SELECT id, harness FROM thread ORDER BY created_at`

    const nextGroup = 50

    for (const [index, ending] of ["Done", "Failed", "Stopped"].entries()) {
      const original = yield* transcripts.read(threads[index]!.id)
      const copy = yield* transcripts.read(threads[index + nextGroup]!.id)
      assert.lengthOf(copy.turns, scale.turns)
      assert.equal(copy.turns.at(-1)?.ended?.ending._tag, ending)

      for (const [i, turn] of copy.turns.entries()) {
        const source = original.turns[i]!
        assert.notEqual(turn.id, source.id)
        assert.deepEqual(turn, {
          ...source,
          id: turn.id,
          ranOn: { harness: threads[index + nextGroup]!.harness, model: null },
          sentAt: DateTime.add(source.sentAt, { hours: nextGroup }),
          ended: { ...source.ended!, at: DateTime.add(source.ended!.at, { hours: nextGroup }) },
          parts: source.parts.map((part) =>
            Predicate.isTagged(part, "ToolCall")
              ? { ...part, toolCallId: `scale-${turn.id}` }
              : part,
          ),
        })
      }
    }

    for (const [index, heavy] of threads.slice(scale.threads).entries()) {
      const { turns } = yield* transcripts.read(heavy.id)
      const reply = turns.at(-1)?.parts.at(-1)
      assert.lengthOf(turns, scale.turns)
      assert.match(
        Predicate.isTagged(reply, "Text") ? reply.text : "",
        new RegExp(`^heavy/transcript-${index + 1}, step 2:`),
      )
    }
  }).pipe(
    Effect.provide(
      Transcripts.layer.pipe(
        Layer.provide(SqliteMigrator.layer({ loader: migrationLoader })),
        Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
      ),
    ),
  ),
)

const gitdir = (path: string) =>
  `gitdir: ${join(path, "demo", "repositories", "repo", ".git", "worktrees", "feature").replaceAll("\\", "/")}`

const database = (path: string) => SqliteClient.layer({ filename: join(path, "glass.db") })

it.live("restores the first saved session with quoted dates and leaves process files behind", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const from = join(home, "before")
    const to = join(home, "after move")
    const claude = join("demo", "claude", ".claude")

    const project = (path: string) =>
      join(claude, "projects", path.replaceAll(/[^a-zA-Z0-9]/g, "-"))

    const transcript = (path: string) => join(path, project(path), "session.jsonl")
    const worktree = join("worktrees", "feature")
    const sessions = join(claude, "sessions")
    const skills = `worktree.skills-${randomUUID()}`
    const literal = "9999-99-99T99:99:99Z and 2026-02-30T00:00:00Z"
    const key = randomUUID()

    for (const folder of [project(from), sessions, skills, worktree])
      mkdirSync(join(from, folder), { recursive: true })

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE thread (folder TEXT)`
      yield* sql`INSERT INTO thread VALUES (${join(from, worktree)})`
      yield* sql`CREATE TABLE thread_receipt (id TEXT PRIMARY KEY) WITHOUT ROWID`
      yield* sql`INSERT INTO thread_receipt VALUES ('receipt')`
    }).pipe(Effect.provide(database(from)))

    writeFileSync(join(from, worktree, ".git"), gitdir(from))
    writeFileSync(hostRecordPath(from), "host")
    writeFileSync(transcript(from), JSON.stringify([from, literal, "2026-01-01T00:00:00Z"]))

    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") })

    try {
      yield* saveDemoSnapshot(key, from)
      vi.setSystemTime(new Date("2026-01-01T00:00:01Z"))
      writeFileSync(transcript(from), JSON.stringify("second save"))
      yield* saveDemoSnapshot(key, from)
      yield* restoreDemoSnapshot(key, to, database(to))
    } finally {
      vi.useRealTimers()
    }

    const folders = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      return yield* sql<{
        folder: string
        id: string
      }>`SELECT folder, id FROM thread, thread_receipt`
    }).pipe(Effect.provide(database(to)))

    assert.deepEqual(folders, [{ folder: join(to, worktree), id: "receipt" }])
    assert.equal(readFileSync(join(to, worktree, ".git"), "utf8"), gitdir(to))
    const restored = JSON.parse(readFileSync(transcript(to), "utf8"))
    assert.deepEqual(restored, [to, literal, "2026-01-01T00:00:01.000Z"])
    assert.isFalse(existsSync(hostRecordPath(to)))
    assert.isFalse(existsSync(join(to, sessions)))
    assert.isFalse(existsSync(join(to, skills)))
  }).pipe(Effect.scoped),
)
