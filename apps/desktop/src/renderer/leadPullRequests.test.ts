import { PullRequestMerged, PullRequestRef } from "@glass/contracts"
import { Array as Arr, DateTime } from "effect"
import { expect, it } from "vite-plus/test"
import { inOrder, type LeadPullRequest } from "./leadPullRequests"
import { openStatus } from "./pullRequestUrgency"
import { mergedLabel } from "./status"
import { openWith } from "../../../server/test/openWith"

const clear = openWith("passing")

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
