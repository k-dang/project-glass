// @vitest-environment happy-dom
import { PullRequest, Reviewer } from "@glass/contracts"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vite-plus/test"
import { pullRequestFields } from "../../test/workspace"
import { StatusChips } from "./PullRequestStatus"

afterEach(cleanup)

const pullRequest = (fields: Partial<PullRequest>) =>
  new PullRequest({ ...pullRequestFields, ...fields })

it("falls back to the reviewers' own states when the repository requires no reviews", () => {
  const cases = [
    [[], "No reviews"],
    [[new Reviewer({ name: "mona", state: "requested" })], "Review requested"],
    [[new Reviewer({ name: "mona", state: "approved" })], "Approved"],
    [
      [
        new Reviewer({ name: "mona", state: "approved" }),
        new Reviewer({ name: "hubot", state: "changes-requested" }),
      ],
      "Changes requested",
    ],
  ] as const

  for (const [reviewers, label] of cases) {
    render(
      <StatusChips pullRequest={pullRequest({ approval: null, reviewers })} onReload={() => {}} />,
    )
    expect(screen.getByText(label)).toBeDefined()
    cleanup()
  }

  render(
    <StatusChips
      pullRequest={pullRequest({ approval: "review-required", reviewers: [] })}
      onReload={() => {}}
    />,
  )
  expect(screen.getByText("Review required")).toBeDefined()
})
