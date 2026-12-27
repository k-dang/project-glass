// @vitest-environment happy-dom
import { Report, TextPart, Thread, TurnFailed } from "@glass/contracts"
import { cleanup, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DateTime, Effect } from "effect"
import { expect, it } from "vite-plus/test"
import { turnEvents, thread } from "../../test/thread"
import { mount } from "../../test/threadApp"
import {
  combined,
  seedReport,
  seedThreadHead,
  seedTranscript,
  type TestBackend,
} from "../../test/testBackend"

const ago = (parts: Partial<DateTime.DateTime.PartsForMath>) =>
  DateTime.subtract(DateTime.nowUnsafe(), parts)

const failedTurn: TestBackend = {
  seed: seedTranscript(
    thread.id,
    turnEvents({
      id: "turn-1",
      message: "Name the user in the greeting",
      context: null,
      sentAt: ago({ hours: 1 }),
      parts: [TextPart.make({ text: "Fixed and tested." })],
      ended: { at: ago({ minutes: 2 }), ending: TurnFailed.make({ reason: "Connection lost" }) },
    }),
  ),
}

const reported = (
  reporter: Thread,
  head: { readonly commit: string; readonly changed: boolean },
  report: Report | null,
): TestBackend => ({
  seed: Effect.andThen(
    seedThreadHead(reporter.id, head),
    report === null ? Effect.void : seedReport(reporter.id, report),
  ),
})

const greetingReport = (
  unchecked: Report["unchecked"],
  more: Pick<Report, "details" | "missing" | "learning"> = {},
) =>
  new Report({
    changed: "The greeting names the user.",
    checked: [{ claim: "It greets Ada by name.", how: "Ran the greeter." }],
    unchecked,
    ...more,
    commit: "a1b2c3d4e5",
    writtenAt: ago({ minutes: 3 }),
  })

const reportOf = async (head: string, report: Report | null) => {
  mount(combined(failedTurn, reported(thread, { commit: head, changed: true }, report)))

  await userEvent.click(await screen.findByRole("button", { name: /Report|No Report/ }))

  return within(await screen.findByRole("region", { name: "Report" }))
}

it("leads a failed Thread's Report with what changed, then what it did not check, and marks it outdated once the branch moved on", async () => {
  const report = await reportOf(
    "f00ba12345",
    greetingReport([{ claim: "Names with accents.", why: "No test data has one." }]),
  )

  expect(screen.getByRole("button", { name: "Report: 1 not checked · Outdated" })).toBeTruthy()

  const heading = report.getByRole("heading")
  expect(heading.textContent).toBe("1 not checked")
  expect(
    report.getByText("The greeting names the user.").compareDocumentPosition(heading) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(report.getByText("Outdated: written before the branch's latest commits.")).toBeTruthy()
  expect(report.getByRole("list", { name: "Not checked" }).textContent).toBe(
    "Names with accents.No test data has one.",
  )
  expect(report.getByText(/^Report at/).textContent).toBe("Report at a1b2c3d · 3m")
})

it("lists a Report's details and what is missing, which counts as a gap, and leaves out the Lead's learning", async () => {
  const report = await reportOf(
    "a1b2c3d4e5",
    greetingReport([], {
      details: ["The page title does too."],
      missing: "The footer still says Hello.",
      learning: "The preview caches pages.",
    }),
  )

  expect(screen.getByRole("button", { name: "Report: Part missing" })).toBeTruthy()
  expect(report.getByRole("heading").textContent).toBe("Part missing")
  expect(report.getByRole("list", { name: "Details" }).textContent).toBe("The page title does too.")
  expect(report.getByText("The footer still says Hello.")).toBeTruthy()
  expect(report.queryByText(/preview caches/)).toBeNull()
})

it("folds away what the agent checked until you open it", async () => {
  const report = await reportOf("a1b2c3d4e5", greetingReport([]))

  expect(report.getByRole("heading").textContent).toBe("No gaps flagged")
  expect(report.queryByRole("list", { name: "Not checked" })).toBeNull()
  expect(report.queryByText(/Outdated/)).toBeNull()
  expect(report.queryByRole("list", { name: "Checked" })).toBeNull()

  await userEvent.click(report.getByRole("button", { name: "What the agent checked (1)" }))

  expect(report.getByRole("list", { name: "Checked" }).textContent).toBe(
    "It greets Ada by name.Ran the greeter.",
  )
})

it("says when a Thread with changes finished without a Report, and shows none for a Thread without changes", async () => {
  const report = await reportOf("a1b2c3d4e5", null)

  expect(report.getByRole("heading").textContent).toBe("No Report")
  expect(report.getByText("The agent changed files without writing one.")).toBeTruthy()

  cleanup()
  mount(combined(failedTurn, reported(thread, { commit: "a1b2c3d4e5", changed: false }, null)))
  expect(await screen.findByText("Fixed and tested.")).toBeTruthy()
  expect(screen.queryByRole("button", { name: /Report/ })).toBeNull()
})
