import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vite-plus/test"
import { glassFeedbackWriter } from "./glassFeedback"

let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "glass-feedback-"))
})

afterEach(() => rm(home, { recursive: true, force: true }))

const now = new Date(2026, 10, 9, 14, 32, 5)

const subject = {
  route: "/threads/one",
  context: { _tag: "Thread" as const, threadId: "one", name: "Fix the greeting" },
}

const capture = (screenshot: string) => ({
  screenshot: Buffer.from(screenshot),
  glassCommit: "86aa4de-dirty",
  now,
})

it("keeps the note with where it was given, beside the screenshot", async () => {
  const writer = glassFeedbackWriter(join(home, "feedback"))
  writer.record(capture("png"))
  const note = "Tour overview is too long\nIt wraps past the fold."
  const file = await writer.finish({ note, subject })

  expect(basename(file)).toBe("2026-11-09-143205-tour-overview-is-too-long.md")
  expect((await readdir(join(home, "feedback"))).toSorted()).toEqual([
    "2026-11-09-143205-tour-overview-is-too-long.md",
    "2026-11-09-143205-tour-overview-is-too-long.png",
  ])

  const [written, details] = (await readFile(file, "utf8")).split("\n\n```json\n")
  expect(written).toBe(note)
  expect(JSON.parse(details!.replace("\n```\n", ""))).toEqual({
    recordedAt: now.toISOString(),
    glassCommit: "86aa4de-dirty",
    ...subject,
  })
})

it("refuses second feedback with the same name rather than overwriting the first", async () => {
  const writer = glassFeedbackWriter(home)
  writer.record(capture("first"))
  const file = await writer.finish({ note: "", subject })
  writer.record(capture("later"))

  await expect(writer.finish({ note: "", subject })).rejects.toThrow("EEXIST")
  expect(await readFile(file.replace(/md$/, "png"), "utf8")).toBe("first")
})
