// @vitest-environment happy-dom
import { Issue, IssueInProgress, Report, Thread } from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import { threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { seedIssues, seedReport, seedThreadHead, seedThreads } from "../../test/testBackend"

const since = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass", color: "violet" },
})

const writer = new Thread({
  ...threadFields,
  id: "writer-1",
  name: "agent/schedule-list",
  branch: "agent/schedule-list",
  startedBy: lead.id,
  issue: 1,
})

const issue = new Issue({
  leadId: lead.id,
  number: 1,
  title: "List every Schedule",
  description: "List every Schedule in Settings, as the user asked.",
  standing: IssueInProgress.make({}),
  pullRequests: [],
  changedAt: since,
})

const report = new Report({
  changed: "Settings lists every Schedule with its next run.",
  details: ["Paused Schedules show last."],
  checked: [{ claim: "The list shows three Schedules", how: "Opened Settings in the browser" }],
  unchecked: [{ claim: "Daylight saving time", why: "The fixture uses UTC." }],
  commit: "abc1234",
  writtenAt: since,
})

const seed = Effect.all([
  seedThreads([lead, writer]),
  seedIssues([issue]),
  seedReport(writer.id, report),
])

const openIssue = async (user: ReturnType<typeof mount>["user"]) => {
  const pane = within(await screen.findByRole("tabpanel", { name: "Lead" }))
  await user.click(await pane.findByRole("tab", { name: /^Issues/ }))
  await user.click(await pane.findByRole("button", { name: /List every Schedule/ }))

  return within(await pane.findByRole("article", { name: "Issue 1: List every Schedule" }))
}

it("lays a finished Thread's result out as steps on its Issue's page, asking nothing of the user", async () => {
  const { user } = mount({ seed }, `/threads/${lead.id}`)

  const page = await openIssue(user)
  const steps = within(await page.findByRole("list", { name: "Steps" }))

  await waitFor(() =>
    expect(
      steps.getAllByRole("listitem", { name: /./ }).map((step) => step.getAttribute("aria-label")),
    ).toEqual(["You asked", `${writer.name} changed`, "Checked", "Gap"]),
  )
  expect(steps.getByText(issue.description)).toBeTruthy()
  expect(steps.getByText(report.changed)).toBeTruthy()
  expect(steps.getByText("Paused Schedules show last.")).toBeTruthy()
  expect(steps.getByText("The fixture uses UTC.")).toBeTruthy()
  expect(steps.queryByRole("button")).toBeNull()
  expect(page.getByRole("region", { name: "Threads" })).toBeTruthy()
})

it("opens the Thread behind an Issue's result with its Highlights showing", async () => {
  const { user } = mount(
    {
      seed,
      handlers: {
        WatchHighlights: ({ threadId }) =>
          Stream.make({
            pinned:
              threadId === writer.id
                ? [
                    {
                      title: "Schedules",
                      note: "The new list",
                      target: "shots/list.png",
                      turnId: "turn-1",
                    },
                  ]
                : [],
            files: threadId === writer.id ? [{ path: "docs/schedules.md", turnId: "turn-1" }] : [],
          }).pipe(Stream.concat(Stream.never)),
      },
    },
    `/threads/${lead.id}`,
  )

  const page = await openIssue(user)
  const steps = within(await page.findByRole("list", { name: "Steps" }))
  await user.click(await steps.findByRole("button", { name: "2 highlights" }))

  const highlights = await screen.findByRole("tabpanel", { name: "Highlights" })
  expect(within(highlights).getByRole("button", { name: /Schedules/ })).toBeTruthy()
  expect(screen.getByRole("heading", { name: writer.name })).toBeTruthy()
})

it("warns on the Issue page when the result was written before the Thread's latest commits", async () => {
  const { user } = mount(
    { seed: Effect.andThen(seed, seedThreadHead(writer.id, "f00ba12")) },
    `/threads/${lead.id}`,
  )

  const page = await openIssue(user)
  const steps = within(await page.findByRole("list", { name: "Steps" }))
  expect(
    await steps.findByText(/^Outdated: written before the branch's latest commits/),
  ).toBeTruthy()
})
