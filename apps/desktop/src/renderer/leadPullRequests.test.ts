import {
  PullRequestClosed,
  PullRequestMerged,
  PullRequestOpen,
  PullRequestRef,
} from "@glass/contracts"
import { Array as Arr, DateTime } from "effect"
import { expect, it } from "vite-plus/test"
import { inOrder, type LeadPullRequest, needsAttention, openStatus } from "./leadPullRequests"
import { closedLabel, mergedLabel } from "./status"
import { openWith } from "../../../server/test/openWith"

const clear = openWith("passing")

const label = (change: Partial<PullRequestOpen>, threadIsWorking = false) =>
  openStatus({ ...clear, ...change }, threadIsWorking).label

const pullRequest = (
  repo: string,
  number: number,
  state: LeadPullRequest["state"],
  status: LeadPullRequest["status"],
): LeadPullRequest => ({
  ref: new PullRequestRef({ owner: "glass-demo", repo, number }),
  url: `https://github.com/glass-demo/${repo}/pull/${number}`,
  state,
  status,
})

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

it("needs attention only for failing checks or conflicts", () => {
  expect(needsAttention(openStatus({ ...clear, checks: "failing" }, false))).toBe(true)
  expect(needsAttention(openStatus({ ...clear, mergeConflict: true }, false))).toBe(true)
  expect(needsAttention(openStatus({ ...clear, changesRequested: true }, false))).toBe(false)
  expect(needsAttention(closedLabel)).toBe(false)
})

it("orders open PRs first, then the rest, whatever order they came in", () => {
  const running = { ...clear, checks: "running" } as const
  const ended = PullRequestMerged.make({ mergedAt: DateTime.makeUnsafe("2026-12-01T10:00:00Z") })

  const ordered = [
    pullRequest("docs", 7, running, openStatus(running, false)),
    pullRequest("greeter", 10, running, openStatus(running, false)),
    pullRequest("greeter", 9, clear, openStatus(clear, false)),
    pullRequest("greeter", 12, ended, mergedLabel),
  ]

  expect(Arr.sort(ordered.toReversed(), inOrder)).toEqual(ordered)
})
