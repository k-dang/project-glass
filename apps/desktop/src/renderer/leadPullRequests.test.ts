import { PullRequestMerged, PullRequestOpen, PullRequestRef } from "@glass/contracts"
import { Array as Arr, DateTime } from "effect"
import { expect, it } from "vite-plus/test"
import { inOrder, type LeadPullRequest, openStatus, readyLook } from "./leadPullRequests"
import { mergedLabel } from "./status"
import { openWith } from "../../../server/test/openWith"

const clear = openWith("passing")

const checked = { threadIsWorking: false, leadChecked: true }

const unchecked = { threadIsWorking: false, leadChecked: false }

const label = (change: Partial<PullRequestOpen>, threadIsWorking = false) =>
  openStatus({ ...clear, ...change }, { threadIsWorking, leadChecked: true }).label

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

it("calls a PR ready only when its Lead checked it and Glass knows nothing is in its way", () => {
  expect(openStatus(clear, checked)).toBe(readyLook)
  expect(openStatus(clear, unchecked).label).toBe("Lead hasn't checked it")
  expect(openStatus({ ...clear, checks: "running" }, unchecked).label).toBe("Checks running")

  expect(label({ mergeConflict: true })).toBe("Conflicts")
  expect(label({ checks: "failing" })).toBe("Checks failing")
  expect(label({ changesRequested: true })).toBe("Changes requested")
  expect(label({ isDraft: true })).toBe("Draft")
  expect(label({}, true)).toBe("Thread still working")
  expect(label({ checks: "running" })).toBe("Checks running")
  expect(label({ checks: "unavailable", mergeConflict: null })).toBe("Checks unavailable")
  expect(label({ mergeConflict: null })).toBe("Conflicts unknown")
})

it("calls a PR without any checks ready once its Lead checked it", () => {
  expect(openStatus(openWith("unavailable"), checked)).toBe(readyLook)
  expect(openStatus(openWith("unavailable"), unchecked).label).toBe("Lead hasn't checked it")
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
    pullRequest("greeter", 2, clear, openStatus(clear, checked)),
    pullRequest("docs", 7, running, openStatus(running, checked)),
    pullRequest("greeter", 10, running, openStatus(running, checked)),
    pullRequest("greeter", 9, clear, openStatus(clear, unchecked)),
    pullRequest("greeter", 12, ended, mergedLabel),
    pullRequest("greeter", 11, null, null),
  ]

  expect(Arr.sort(ordered.toReversed(), inOrder)).toEqual(ordered)
})
