import {
  DIAGNOSTIC_FORMAT,
  CapturedContext,
  PullRequestContext,
  PullRequestRef,
  Revision,
} from "@glass/contracts"
import { Schema } from "effect"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vite-plus/test"
import { dogfoodReportWriter } from "./dogfoodReports"

let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "glass-dogfood-reports-"))
})

afterEach(() => rm(home, { recursive: true, force: true }))

const revision = new Revision({ base: "base-sha", head: "head-sha" })

const context = Schema.encodeSync(CapturedContext)(
  PullRequestContext.make({
    pullRequest: new PullRequestRef({ owner: "octo-org", repo: "glass", number: 42 }),
    revision,
  }),
)

const noSubject = { route: "/threads/new", context: null, tour: null, agentReview: null }

const tour = {
  at: "2026-11-09T14:00:00.000Z",
  source: "backend",
  launch_id: "1833851a-e162-478d-abcf-bc5a5110bfe8",
  platform: "win32-x64",
  level: "WARN",
  event: "Tour",
  duration_ms: 101,
  outcome: "failure",
}

const recorded = { ...tour, format: DIAGNOSTIC_FORMAT, error: { tag: "GitFailed", code: 1 } }

const current = JSON.stringify(recorded)

const record = async () => {
  const log = [
    JSON.stringify({ ...tour, details: ["private history"] }),
    "process output",
    JSON.stringify({
      ...recorded,
      details: ["private details"],
      error: { ...recorded.error, message: "private" },
    }),
    JSON.stringify({ format: DIAGNOSTIC_FORMAT, message: "private output" }),
    current,
  ].join("\n")

  await writeFile(join(home, "backend.log"), log)

  const writer = dogfoodReportWriter(join(home, "reports"))

  const id = await writer.record({
    screenshot: Buffer.from("png"),
    backendLogPath: join(home, "backend.log"),
    settingsPath: join(home, "settings.json"),
    glassCommit: "86aa4de-dirty",
    now: new Date(2026, 10, 9, 14, 32, 5),
  })

  return { writer, id }
}

it("captures only complete Glass diagnostics at record time and names the report after its note", async () => {
  const { writer, id } = await record()
  await writeFile(join(home, "backend.log"), `${current}\n${current}\n`)

  const folder = await writer.finish({
    id,
    note: "Tour overview is too long\nIt wraps past the fold.",
    subject: {
      route: "/reviews/octo-org/glass/42",
      context,
      tour: null,
      agentReview: {
        revision,
        writtenAt: "2026-11-09T14:00:00.000Z",
        markdown: "# Main risk",
        hotspots: [],
        lowAttention: [],
        threadId: "review-agent",
      },
    },
  })

  expect(basename(folder)).toBe("2026-11-09-143205-tour-overview-is-too-long")
  expect((await readdir(folder)).toSorted()).toEqual([
    "agent-review.md",
    "backend.log",
    "note.md",
    "screenshot.png",
    "subject.json",
  ])
  const lines = (await readFile(join(folder, "backend.log"), "utf8")).trimEnd().split("\n")
  expect(lines.map((line) => JSON.parse(line))).toEqual([recorded])
  expect(JSON.parse(await readFile(join(folder, "subject.json"), "utf8"))).toEqual({
    recordedAt: new Date(2026, 10, 9, 14, 32, 5).toISOString(),
    glassCommit: "86aa4de-dirty",
    route: "/reviews/octo-org/glass/42",
    context,
    agentReview: {
      revision,
      writtenAt: "2026-11-09T14:00:00.000Z",
      hotspots: [],
      lowAttention: [],
      threadId: "review-agent",
    },
  })
})

it("refuses a second report with the same name rather than overwriting the first", async () => {
  const { writer, id } = await record()
  const folder = await writer.finish({ id, note: "", subject: noSubject })

  const later = await writer.record({
    screenshot: Buffer.from("later"),
    backendLogPath: join(home, "backend.log"),
    settingsPath: join(home, "settings.json"),
    glassCommit: "86aa4de",
    now: new Date(2026, 10, 9, 14, 32, 5),
  })

  await expect(writer.finish({ id: later, note: "", subject: noSubject })).rejects.toThrow("EEXIST")
  expect(await readFile(join(folder, "screenshot.png"), "utf8")).toBe("png")
})
