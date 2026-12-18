import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { hostRecordPath } from "../src/agentHost/hostAddress"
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

it.live("restores a resumable session with quoted dates and leaves process files behind", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const from = join(home, "before")
    const to = join(home, "after")
    const claude = join("demo", "claude", ".claude")
    const project = join(claude, "projects", "project")
    const transcript = join(project, "session.jsonl")
    const sessions = join(claude, "sessions")
    const skills = `worktree.skills-${randomUUID()}`
    const literal = "9999-99-99T99:99:99Z and 2026-02-30T00:00:00Z"
    const key = randomUUID()

    for (const folder of [project, sessions, skills])
      mkdirSync(join(from, folder), { recursive: true })

    writeFileSync(hostRecordPath(from), "host")
    writeFileSync(join(from, transcript), JSON.stringify([from, literal, "2026-01-01T00:00:00Z"]))

    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") })

    try {
      yield* saveDemoSnapshot(key, from)
      vi.setSystemTime(new Date("2026-01-01T00:00:01Z"))
      yield* restoreDemoSnapshot(key, to, SqliteClient.layer({ filename: ":memory:" }))
    } finally {
      vi.useRealTimers()
    }

    const restored = JSON.parse(readFileSync(join(to, transcript), "utf8"))
    assert.deepEqual(restored, [to, literal, "2026-01-01T00:00:01.000Z"])
    assert.isFalse(existsSync(hostRecordPath(to)))
    assert.isFalse(existsSync(join(to, sessions)))
    assert.isFalse(existsSync(join(to, skills)))
  }).pipe(Effect.scoped),
)
