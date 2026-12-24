import { PullRequestMerged, PullRequestOpen, PullRequestRef } from "@glass/contracts"
import { Array as Arr, DateTime } from "effect"
import { expect, it } from "vite-plus/test"
import { inOrder, type LeadPullRequest, openStatus, readyLook } from "./leadPullRequests"
import { mergedLabel } from "./status"

const clear = PullRequestOpen.make({
  checks: "passing",
  isDraft: false,
  mergeConflict: false,
  changesRequested: false,
})

const label = (change: Partial<PullRequestOpen>, working = false) =>
  openStatus({ ...clear, ...change }, working).label

const pullRequest = (
  repo: string,
  number: number,
  state: LeadPullRequest["state"],
  status: LeadPullRequest["status"],
): LeadPullRequest => ({
  ref: new PullRequestRef({ owner: "glass-demo", repo, number }),
  title: "Greet",
  state,
  status,
})

it("calls a PR ready only when Glass knows nothing is in its way", () => {
  expect(openStatus(clear, false)).toBe(readyLook)

  expect(label({ mergeConflict: true })).toBe("Conflicts")
  expect(label({ checks: "failing" })).toBe("Checks failing")
  expect(label({ changesRequested: true })).toBe("Changes requested")
  expect(label({ isDraft: true })).toBe("Draft")
  expect(label({}, true)).toBe("Thread still working")
  expect(label({ checks: "running" })).toBe("Checks running")
  expect(label({ checks: "unavailable" })).toBe("Checks unavailable")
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

it("orders ready PRs first, then other open ones, then the rest, whatever order they came in", () => {
  const running = { ...clear, checks: "running" } as const
  const ended = PullRequestMerged.make({ mergedAt: DateTime.makeUnsafe("2026-12-01T10:00:00Z") })

  const ordered = [
    pullRequest("greeter", 2, clear, openStatus(clear, false)),
    pullRequest("docs", 7, running, openStatus(running, false)),
    pullRequest("greeter", 10, running, openStatus(running, false)),
    pullRequest("greeter", 9, clear, openStatus(clear, true)),
    pullRequest("greeter", 12, ended, mergedLabel),
    pullRequest("greeter", 11, null, null),
  ]

  expect(Arr.sort(ordered.toReversed(), inOrder)).toEqual(ordered)
})
