import type { PullRequestOpen } from "@glass/contracts"
import { Array as Arr } from "effect"
import { expect, it } from "vite-plus/test"
import { byUrgency, openStatus } from "./pullRequestUrgency"
import { openWith } from "../../../server/test/openWith"

const clear = openWith("passing")

const label = (change: Partial<PullRequestOpen>, threadIsWorking = false) =>
  openStatus({ ...clear, ...change }, threadIsWorking).label

it("says what GitHub knows about an open PR, or that its Thread still works", () => {
  expect(label({})).toBe("Checks passing")
  expect(label({ checks: "unavailable" })).toBe("Open")
  expect(label({ mergeConflict: true })).toBe("Conflicts")
  expect(label({ checks: "failing" })).toBe("Checks failing")
  expect(label({ changesRequested: true })).toBe("Changes requested")
  expect(label({ isDraft: true })).toBe("Draft")
  expect(label({}, true)).toBe("Thread still working")
  expect(label({ checks: "running" })).toBe("Checks running")
  expect(label({ checks: "unavailable", mergeConflict: null })).toBe("Checks unavailable")
  expect(label({ mergeConflict: null })).toBe("Conflicts unknown")
})

it("shows the status most in the way as each one above it clears", () => {
  const all = {
    checks: "failing",
    isDraft: true,
    mergeConflict: true,
    changesRequested: true,
  } as const

  expect(label(all, true)).toBe("Conflicts")
  expect(label({ ...all, mergeConflict: null }, true)).toBe("Checks failing")
  expect(label({ ...all, mergeConflict: null, checks: "running" }, true)).toBe("Changes requested")
  expect(label({ isDraft: true, mergeConflict: null, checks: "running" }, true)).toBe("Draft")
  expect(label({ mergeConflict: null, checks: "running" }, true)).toBe("Thread still working")
  expect(label({ mergeConflict: null, checks: "running" }, false)).toBe("Checks running")
  expect(label({ mergeConflict: null, checks: "unavailable" }, false)).toBe("Checks unavailable")
})

it("ranks blocked PRs above running ones, and a draft's running checks with what can wait", () => {
  const ranked = Arr.sort(
    [
      openStatus({ ...clear, isDraft: true, checks: "running" }, false),
      openStatus({ ...clear, checks: "running" }, false),
      openStatus({ ...clear, changesRequested: true }, false),
    ],
    byUrgency,
  )

  expect(ranked.map((status) => status.label)).toEqual([
    "Changes requested",
    "Checks running",
    "Draft",
  ])
})
