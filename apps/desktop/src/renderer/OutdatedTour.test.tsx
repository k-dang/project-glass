// @vitest-environment happy-dom
import { Revision, type Tour } from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import type { UserEvent } from "@testing-library/user-event"
import { afterEach, expect, it } from "vite-plus/test"
import {
  chapter,
  changes,
  fileOrder,
  mountTourWorkspace,
  openTourOrder,
  resetTourWorkspace,
  writeOnPi,
} from "../../test/tourWorkspace"
import { eventually } from "../../test/eventually"
import { changedFile, pullRequestRef, savedTour, tourChapter } from "../../test/workspace"

afterEach(resetTourWorkspace)

const files = [changedFile("api.ts"), changedFile("greet.ts"), changedFile("new.ts")]

const older: Tour = {
  ...savedTour([
    tourChapter("Greet by name", ["greet.ts", "gone.ts"]),
    tourChapter("Drop the old helper", ["removed.ts"]),
    tourChapter("Expose the greeting", ["api.ts"]),
  ]),
}

const mount = (writtenFor: (current: Revision) => Revision) =>
  mountTourWorkspace({
    files,
    tour: (current) => ({ ...older, revision: writtenFor(current) }),
    setup: writeOnPi,
  })

const olderHead = (current: Revision) =>
  new Revision({ base: current.base, head: "0123456789abcdef" })

const answerOf = ({ intent, chapters }: Tour) => ({ intent, chapters, unplacedFiles: [] })

const sidebar = () => screen.getByRole("region", { name: "Saved Tour" })

const tourInMenu = async (user: UserEvent) => {
  await user.click(screen.getByRole("button", { name: "Agent work" }))

  return within(await screen.findByRole("listitem", { name: "Tour" }))
}

// Flaky: the Tour tab never showed in two targeted desktop runs; passed with the same seed and alone.
// oxlint-disable-next-line vitest/no-disabled-tests -- skipped as flaky per docs/flaky-tests.md.
it.skip("reads an outdated Tour against the files the PR has now", async () => {
  const f = mount(olderHead)
  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))

  expect(await within(sidebar()).findByText("Outdated")).toBeDefined()
  expect(within(sidebar()).getByText("Greet people by name.")).toBeDefined()
  expect(within(sidebar()).getAllByLabelText("0 of 1 files viewed")).toHaveLength(2)
  expect(
    within(within(sidebar()).getByRole("button", { name: /Drop the old helper/ })).queryByLabelText(
      /files viewed/,
    ),
  ).toBeNull()

  await openTourOrder(f.user)
  await waitFor(() => expect(fileOrder()).toEqual(["greet.ts", "api.ts", "new.ts"]))
  expect((await tourInMenu(f.user)).getByText(/Written for head/).textContent).toBe(
    "Written for head 0123456",
  )
  await f.user.keyboard("{Escape}")
  expect(within(changes()).getByText("greet.ts summary")).toBeDefined()
  expect(within(changes()).queryByText("gone.ts summary")).toBeNull()
  expect(chapter("Everything else").textContent).toContain("0/1 viewed")

  const dropped = chapter("Drop the old helper")
  expect(dropped.textContent).toContain("Drop the old helper explained.")
  expect(dropped.textContent).not.toContain("viewed")
  expect(
    within(dropped).queryByRole("checkbox", { name: "Chapter viewed: Drop the old helper" }),
  ).toBeNull()

  await f.user.click(
    within(chapter("Greet by name")).getByRole("checkbox", {
      name: "Chapter viewed: Greet by name",
    }),
  )
  expect(within(sidebar()).getByLabelText("All files viewed")).toBeDefined()
  await eventually(async () =>
    expect((await f.pullRequest()).viewedPaths).toEqual(new Set(["greet.ts"])),
  )
})

// Flaky: timed out after 30s in a full root run; passed with the same seed.
// oxlint-disable-next-line vitest/no-disabled-tests -- skipped as flaky per docs/flaky-tests.md.
it.skip("treats a Tour as outdated when only its base differs, and current when both match", async () => {
  const f = mount((current) => new Revision({ base: "a0", head: current.head }))
  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  expect(await within(sidebar()).findByText("Outdated")).toBeDefined()

  await f.user.click(within(sidebar()).getByRole("button", { name: "Rewrite" }))
  await f.runners.ready()
  await f.runners.answer({ ...answerOf(older), intent: "Greet people by their name." })
  expect(await within(sidebar()).findByText("Greet people by their name.")).toBeDefined()
  expect(within(sidebar()).queryByText("Outdated")).toBeNull()

  await f.user.click(within(sidebar()).getByRole("button", { name: "Rewrite" }))
  await waitFor(() => expect(f.write).toHaveBeenCalledTimes(2))
  expect(f.write).toHaveBeenLastCalledWith(
    { pullRequest: pullRequestRef, revision: await f.revision() },
    expect.anything(),
  )
})

// Flaky: timed out after 30s in a full root run on a loaded machine; passed alone and with the same seed.
// oxlint-disable-next-line vitest/no-disabled-tests -- skipped as flaky per docs/flaky-tests.md.
it.skip("keeps the old Tour readable through a rewrite until its replacement arrives", async () => {
  const f = mount(olderHead)
  await openTourOrder(f.user)
  await waitFor(() => expect(fileOrder()).toEqual(["greet.ts", "api.ts", "new.ts"]))
  await f.user.click(screen.getByRole("tab", { name: "Tour" }))
  await f.user.click((await tourInMenu(f.user)).getByRole("button", { name: "Rewrite" }))
  await f.user.keyboard("{Escape}")
  expect(await screen.findByText("Checking agent…")).toBeDefined()
  expect(f.write).toHaveBeenCalledWith(
    { pullRequest: pullRequestRef, revision: await f.revision() },
    expect.anything(),
  )
  expect(screen.queryByRole("button", { name: "Rewrite" })).toBeNull()
  expect(within(sidebar()).getByText("Greet people by name.")).toBeDefined()

  await f.runners.ready()
  expect(await screen.findByText("openai/gpt-test")).toBeDefined()
  expect(within(sidebar()).getByRole("button", { name: /Greet by name/ })).toBeDefined()
  expect(chapter("Greet by name").textContent).toContain("Greet by name explained.")

  await f.user.click(screen.getByRole("button", { name: "Cancel" }))
  await waitFor(() => expect(f.cancel).toHaveBeenCalled())
  expect(await within(sidebar()).findByRole("button", { name: "Rewrite" })).toBeDefined()
  expect(within(sidebar()).getByText("Greet people by name.")).toBeDefined()

  await f.user.click(within(sidebar()).getByRole("button", { name: "Rewrite" }))
  await f.runners.ready()
  await f.runners.fail(
    "authentication",
    "pi couldn't sign in to openai. Sign in again, then try again.",
  )
  expect(await screen.findByText(/pi couldn't sign in to openai/)).toBeDefined()
  expect(within(sidebar()).getByText("Greet people by name.")).toBeDefined()
  expect(chapter("Greet by name").textContent).toContain("Greet by name explained.")
  await f.user.click(screen.getByRole("button", { name: "Try again" }))
  await f.runners.ready()
  expect(f.write).toHaveBeenCalledTimes(3)

  await f.runners.answer({
    intent: "Welcome newcomers.",
    chapters: [tourChapter("Add the welcome", ["new.ts"])],
    unplacedFiles: ["greet.ts", "api.ts"],
  })
  expect(await within(sidebar()).findByText("Welcome newcomers.")).toBeDefined()
  expect((await tourInMenu(f.user)).queryByText("Outdated")).toBeNull()
  await f.user.keyboard("{Escape}")
  expect(within(sidebar()).queryByText("Greet by name")).toBeNull()
  await waitFor(() => expect(fileOrder()).toEqual(["new.ts", "greet.ts", "api.ts"]))
  expect(chapter("Add the welcome").textContent).toContain("CHAPTER 01 / 01")
})
