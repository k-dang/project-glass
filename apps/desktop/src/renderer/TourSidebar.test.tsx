// @vitest-environment happy-dom
import { TourFailure } from "@glass/contracts"
import { act, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Deferred, Effect } from "effect"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { mountTourWorkspace, resetTourWorkspace, writeOnPi } from "../../test/tourWorkspace"
import { pullRequestRef } from "../../test/workspace"

afterEach(() => {
  vi.useRealTimers()
  resetTourWorkspace()
})

const commandFailure = (message: string) =>
  new TourFailure({ reason: "storage", runner: null, message })

it("writes only on request", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const f = mountTourWorkspace({ setup: writeOnPi })
  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  expect(f.write).not.toHaveBeenCalled()
  await f.user.click(await screen.findByRole("button", { name: "Write Tour" }))
  expect(await screen.findByText("Checking agent…")).toBeDefined()
  expect(f.write).toHaveBeenCalledWith(
    { pullRequest: pullRequestRef, revision: await f.revision() },
    expect.anything(),
  )

  await f.runners.ready()
  expect(await screen.findByText("Writing Tour…")).toBeDefined()
  expect(screen.getByText("openai/gpt-test")).toBeDefined()
  vi.setSystemTime(Date.now() + 65_000)
  await f.user.click(screen.getByRole("tab", { name: /^Notes/ }))
  await f.user.click(screen.getByRole("tab", { name: "Tour" }))
  expect(
    within(await screen.findByRole("tabpanel", { name: "Tour" })).getByLabelText("Time elapsed")
      .textContent,
  ).toBe("1:05")

  await f.user.click(screen.getByRole("button", { name: "Cancel" }))
  await waitFor(() => expect(f.cancel).toHaveBeenCalled())
  expect(await screen.findByRole("button", { name: "Write Tour" })).toBeDefined()
})

// Flaky: the Tour tab never showed in two targeted desktop runs; passed with the same seed and alone.
// oxlint-disable-next-line vitest/no-disabled-tests -- skipped as flaky per docs/flaky-tests.md.
it.skip("explains a runner failure and retries from the same sidebar", async () => {
  const f = mountTourWorkspace({
    tourFailure: new TourFailure({
      reason: "not-ready",
      runner: null,
      message: "Claude Code's login could not be verified. Run claude auth login.",
    }),
  })

  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  expect(await screen.findByRole("alert")).toBeDefined()
  expect(
    screen.getByText("Claude Code's login could not be verified. Run claude auth login."),
  ).toBeDefined()
  await f.user.click(screen.getByRole("button", { name: "Try again" }))
  expect(await screen.findByText("Checking agent…")).toBeDefined()
  expect(f.write).toHaveBeenCalledTimes(1)
  expect(f.write).toHaveBeenCalledWith(
    { pullRequest: pullRequestRef, revision: await f.revision() },
    expect.anything(),
  )

  await f.runners.refuse("not-ready", "Claude Code is not signed in.")
  expect(await screen.findByText("Claude Code is not signed in.")).toBeDefined()
  await f.user.click(screen.getByRole("button", { name: "Try again" }))
  expect(await screen.findByText("Checking agent…")).toBeDefined()
  expect(f.write).toHaveBeenCalledTimes(2)
})

const replacesFailedCommand = async (first: "write" | "cancel") => {
  const f = mountTourWorkspace({ waiting: true })
  const second = first === "write" ? "cancel" : "write"
  const labels = { write: "Write now", cancel: "Cancel" }
  const response = Effect.runSync(Deferred.make<void, TourFailure>())

  f[first].mockImplementationOnce(() => Effect.fail(commandFailure("First command failed")))
  f[second].mockImplementationOnce(() => Deferred.await(response))

  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  await f.user.click(await screen.findByRole("button", { name: labels[first] }))
  expect(await screen.findByText("First command failed")).toBeDefined()

  await f.user.click(screen.getByRole("button", { name: labels[second] }))
  await waitFor(() => {
    expect(f[second]).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("alert")).toBeNull()

    for (const name of Object.values(labels))
      expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true)
  })
  expect(screen.getByText("Waiting to write…")).toBeDefined()

  await act(async () => {
    await Effect.runPromise(Deferred.fail(response, commandFailure("Second command failed")))
  })
  expect(await screen.findByText("Second command failed")).toBeDefined()
  expect(screen.getAllByRole("alert")).toHaveLength(1)
  expect(screen.queryByText("First command failed")).toBeNull()

  await f.user.click(screen.getByRole("button", { name: "Try again" }))
  await waitFor(() => expect(f[second]).toHaveBeenCalledTimes(2))
  expect(f[first]).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole("alert")).toBeNull()
}

// oxlint-disable-next-line vitest/expect-expect -- replacesFailedCommand asserts.
it.each(["write"] as const)(
  "replaces a failed %s command when the other action is requested",
  replacesFailedCommand,
)

// Flaky: the cancel case timed out in afterEach disposeRegistries in a full root run; passed with the same seed.
// oxlint-disable-next-line vitest/no-disabled-tests, vitest/expect-expect -- skipped as flaky per docs/flaky-tests.md; replacesFailedCommand asserts.
it.skip.each(["cancel"] as const)(
  "replaces a failed %s command when the other action is requested",
  replacesFailedCommand,
)

it("restores the intent and ordered Chapters using safe inline formatting", async () => {
  const f = mountTourWorkspace({
    tour: (revision) => ({
      revision,
      writtenAt: DateTime.makeUnsafe("2026-10-22T00:00:00Z"),
      intent: "Fix **names** with `Person`. <img src=x> [link](https://example.com)",
      chapters: [
        {
          title: "Name the greeting",
          explanation: "Behavior changes.",
          files: [{ path: "greet.ts", summary: "Greets a person." }],
        },
        { title: "Document usage", explanation: "Show an example.", files: [] },
      ],
      everythingElse: [],
    }),
  })

  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  const saved = await screen.findByRole("region", { name: "Saved Tour" })
  expect(saved.querySelector("strong")?.textContent).toBe("names")
  expect(saved.querySelector("code")?.textContent).toBe("Person")
  expect(saved.querySelector("img, a")).toBeNull()
  expect(saved.textContent).toContain("<img src=x> [link](https://example.com)")
  expect(Array.from(saved.querySelectorAll("li"), (item) => item.textContent)).toEqual([
    "01Name the greeting",
    "02Document usage",
  ])
  expect(screen.queryByRole("button", { name: "Write Tour" })).toBeNull()
  expect(f.write).not.toHaveBeenCalled()
})

// Flaky: the Tour tab never showed in a full root run; passed with the same seed.
// oxlint-disable-next-line vitest/no-disabled-tests -- skipped as flaky per docs/flaky-tests.md.
it.skip("receives the saved Tour while reviewing another sidebar tab", async () => {
  const f = mountTourWorkspace()
  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  await f.user.click(await screen.findByRole("button", { name: "Write Tour" }))
  await f.user.click(screen.getByRole("tab", { name: /^Notes/ }))
  await f.runners.ready()
  await f.runners.answer({
    intent: "Explain the greeting.",
    chapters: [{ title: "Greeting", explanation: "What changed.", files: [] }],
    unplacedFiles: [],
  })
  await f.user.click(screen.getByRole("tab", { name: "Tour" }))
  const sidebar = await screen.findByRole("region", { name: "Saved Tour" })
  expect(within(sidebar).getByText("Explain the greeting.")).toBeDefined()
  expect(f.write).toHaveBeenCalledTimes(1)
  expect(f.cancel).not.toHaveBeenCalled()
})
