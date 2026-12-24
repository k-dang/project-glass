// @vitest-environment happy-dom
import { FollowedRepository, Report, Thread } from "@glass/contracts"
import { screen, within } from "@testing-library/react"
import { DateTime, Effect } from "effect"
import { expect, it } from "vite-plus/test"
import { base } from "../../test/pullRequests"
import {
  combined,
  FakeGitHub,
  seedReport,
  seedThreadHead,
  seedThreads,
  type TestBackend,
  VIEWER,
} from "../../test/testBackend"
import { threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"

const head = "a1b2c3d4e5"

const writer = new Thread({
  ...threadFields,
  id: "restart-1",
  name: "agent/keep-schedules",
  checkout: {
    ...threadFields.checkout,
    repository: new FollowedRepository({ owner: "octo-org", repo: "glass" }),
  },
  branch: "agent/8357",
})

const report = (commit: string) =>
  new Report({
    changed: "Schedules survive a restart.",
    checked: [{ claim: "A Schedule fires after a restart.", how: "Restarted the backend." }],
    unchecked: [],
    commit,
    writtenAt: DateTime.subtract(DateTime.nowUnsafe(), { minutes: 3 }),
  })

const pullRequestBy = (reportedAt: string): TestBackend =>
  combined(
    {
      seed: Effect.all([
        seedThreads([writer]),
        seedThreadHead(writer.id, { commit: reportedAt, changed: true }),
        seedReport(writer.id, report(reportedAt)),
        Effect.map(FakeGitHub, (github) =>
          github.seedPullRequest({
            owner: "octo-org",
            repo: "glass",
            number: 8357,
            title: "Keep Schedules across a restart",
            author: VIEWER.login,
            headBranch: "agent/8357",
            base: base("b0"),
            head: base(head),
          }),
        ),
      ]),
    },
    {
      setup: (client) =>
        Effect.andThen(
          client.FollowRepository({ input: "octo-org/glass" }),
          client.ListPullRequests(),
        ),
    },
  )

const reportChip = () => screen.findByRole("button", { name: /Report/ })

it("shows the Report of the Thread that wrote a PR beside its checks", async () => {
  const { user } = mount(pullRequestBy(head), "/reviews/octo-org/glass/8357")

  const chip = await reportChip()
  expect(chip.textContent).toBe("Report · No gaps flagged")
  await user.click(chip)

  const shown = within(await screen.findByRole("region", { name: "Report" }))
  expect(shown.getByRole("heading").textContent).toBe("No gaps flagged")
  expect(shown.getByText("Schedules survive a restart.")).toBeTruthy()
  expect(screen.getByRole("link", { name: "Open the Thread that wrote it" })).toBeTruthy()
})

it("says when the Report was written at another commit than the PR's head", async () => {
  const { user } = mount(pullRequestBy("0dd0dd0dd0"), "/reviews/octo-org/glass/8357")

  const chip = await reportChip()
  expect(chip.textContent).toBe("Report is for another commit")
  await user.click(chip)

  const shown = within(await screen.findByRole("region", { name: "Report" }))
  expect(shown.getByText(/the PR's head/).textContent).toBe(
    "Written at 0dd0dd0, not at the PR's head a1b2c3d.",
  )
})
