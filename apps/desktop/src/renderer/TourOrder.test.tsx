// @vitest-environment happy-dom
import { BinaryFile, type Tour } from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, it } from "vite-plus/test"
import { findToast } from "../../test/toast"
import {
  chapter,
  changes,
  fileOrder,
  mountTourWorkspace,
  openTourOrder,
  resetTourWorkspace,
} from "../../test/tourWorkspace"
import { eventually } from "../../test/eventually"
import { changedFile, savedTour } from "../../test/workspace"

afterEach(resetTourWorkspace)

const files = [
  changedFile("api.ts"),
  changedFile("greet.ts"),
  changedFile("greet.test.ts"),
  changedFile("logo.png", BinaryFile.make({})),
  changedFile("notes.md"),
]

const tour = savedTour([
  {
    title: "Greet by name",
    explanation: "The greeting now takes a `name`.",
    files: [
      { path: "greet.ts", summary: "Builds the greeting from a name." },
      { path: "greet.test.ts", summary: "Covers the named greeting." },
    ],
  },
  {
    title: "Expose the greeting",
    explanation: "The API passes the name through.",
    files: [
      { path: "api.ts", summary: "Forwards the name." },
      { path: "logo.png", summary: "Shows the new logo." },
    ],
  },
])

const all = ["greet.ts", "greet.test.ts", "api.ts", "logo.png", "notes.md"]

const toggles = (...paths: Array<string>) =>
  paths.map((path) =>
    within(changes())
      .getByRole("button", { name: (name) => name === `Show ${path}` || name === `Hide ${path}` })
      .getAttribute("aria-label"),
  )

const mount = (saved: Tour | null = tour) =>
  mountTourWorkspace(
    saved === null ? { files } : { files, tour: (current) => ({ ...saved, revision: current }) },
  )

it("reads Changes in Tour order, with Chapter explanations beside continuous diffs", async () => {
  const f = mount()
  await openTourOrder(f.user)

  await waitFor(() => expect(fileOrder()).toEqual(all))
  expect(screen.getByRole("button", { name: "Tour" }).getAttribute("aria-pressed")).toBe("true")

  const first = chapter("Greet by name")
  expect(first.textContent).toContain("CHAPTER 01 / 02")
  expect(first.querySelector("code")?.textContent).toBe("name")
  expect(chapter("Expose the greeting").textContent).toContain("CHAPTER 02 / 02")
  expect(chapter("Everything else")).toBeDefined()
  expect(within(changes()).getByText("Builds the greeting from a name.")).toBeDefined()
  expect(within(changes()).getByText("Shows the new logo.")).toBeDefined()
})

it("opens Changes in Path order, and remembers Tour order across workspace tabs", async () => {
  const f = mount()
  await f.user.click(await screen.findByRole("tab", { name: "Changes" }))

  await waitFor(() =>
    expect(fileOrder()).toEqual(["api.ts", "greet.test.ts", "greet.ts", "logo.png", "notes.md"]),
  )
  expect(screen.getByRole("button", { name: "Path" }).getAttribute("aria-pressed")).toBe("true")
  expect(within(changes()).queryByRole("region", { name: "Greet by name" })).toBeNull()
  expect(within(changes()).queryByText("Builds the greeting from a name.")).toBeNull()

  await f.user.click(screen.getByRole("button", { name: "Tour" }))
  await f.user.click(screen.getByRole("tab", { name: "Overview" }))
  await f.user.click(screen.getByRole("tab", { name: "Changes" }))
  await waitFor(() => expect(fileOrder()).toEqual(all))
  expect(screen.getByRole("button", { name: "Tour" }).getAttribute("aria-pressed")).toBe("true")
})

it("shows Changes full screen in either order, hiding the PR header until Escape", async () => {
  const f = mount()
  await f.user.click(await screen.findByRole("tab", { name: "Changes" }))
  const fullScreen = await screen.findByRole("button", { name: "Full screen" })

  await f.user.click(fullScreen)
  expect(fullScreen.getAttribute("aria-pressed")).toBe("true")
  expect(screen.queryByRole("button", { name: "Back to PRs" })).toBeNull()

  await f.user.keyboard("{Escape}")
  expect(fullScreen.getAttribute("aria-pressed")).toBe("false")
  expect(screen.getByRole("button", { name: "Back to PRs" })).toBeDefined()

  await f.user.click(screen.getByRole("button", { name: "Path" }))
  await f.user.keyboard("f")
  expect(fullScreen.getAttribute("aria-pressed")).toBe("true")
  expect(screen.queryByRole("button", { name: "Back to PRs" })).toBeNull()
})

it("saves Chapter and file progress", async () => {
  const f = mount()
  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  const sidebar = screen.getByRole("region", { name: "Saved Tour" })
  expect(within(sidebar).getAllByLabelText("0 of 2 files viewed")).toHaveLength(2)

  await openTourOrder(f.user)

  const mark = await waitFor(() =>
    within(chapter("Greet by name")).getByRole("checkbox", {
      name: "Chapter viewed: Greet by name",
    }),
  )

  await f.user.click(mark)
  await eventually(async () =>
    expect((await f.pullRequest()).viewedPaths).toEqual(new Set(["greet.ts", "greet.test.ts"])),
  )
  expect(within(sidebar).getByLabelText("All files viewed")).toBeDefined()

  await f.user.click(within(chapter("Greet by name")).getByRole("button", { expanded: false }))
  expect(chapter("Greet by name").textContent).toContain("2/2 viewed")

  await f.user.click(within(changes()).getByRole("checkbox", { name: "Viewed: greet.ts" }))
  await eventually(async () =>
    expect((await f.pullRequest()).viewedPaths).toEqual(new Set(["greet.test.ts"])),
  )
  expect(chapter("Greet by name").textContent).toContain("1/2 viewed")

  await f.user.click(within(changes()).getByRole("checkbox", { name: "Viewed: api.ts" }))
  expect(chapter("Expose the greeting").textContent).toContain("1/2 viewed")
  expect(within(sidebar).getAllByLabelText("1 of 2 files viewed")).toHaveLength(2)
  await waitFor(() =>
    expect(within(changes()).queryAllByRole("checkbox", { busy: true })).toHaveLength(0),
  )
  expect((await f.pullRequest()).viewedPaths).toContain("api.ts")
})

it("collapses a saved viewed Chapter to one row until reopened", async () => {
  const f = mountTourWorkspace({
    files,
    viewedPaths: ["greet.ts", "greet.test.ts"],
    tour: (current) => ({ ...tour, revision: current }),
  })

  await openTourOrder(f.user)

  const row = await waitFor(() =>
    within(chapter("Greet by name")).getByRole("button", { expanded: false }),
  )

  expect(row.textContent).toContain("The greeting now takes a name.")
  expect(row.textContent).toContain("2 files")
  expect(fileOrder()).toEqual(["api.ts", "logo.png", "notes.md"])

  await f.user.click(row)
  expect(chapter("Greet by name").textContent).toContain("2/2 viewed")
  expect(fileOrder()).toEqual(all)

  await f.user.click(
    within(chapter("Greet by name")).getByRole("button", {
      name: "Collapse Chapter: Greet by name",
    }),
  )
  expect(within(chapter("Greet by name")).getByRole("button", { expanded: false })).toBeDefined()
})

it("folds a file when marked Viewed and unfolds it when unmarked", async () => {
  const f = mount(null)
  await f.user.click(await screen.findByRole("tab", { name: "Changes" }))
  const viewed = await within(changes()).findByRole("checkbox", { name: "Viewed: api.ts" })

  await f.user.click(viewed)
  expect(toggles("api.ts")).toEqual(["Show api.ts"])
  await eventually(async () =>
    expect((await f.pullRequest()).viewedPaths).toEqual(new Set(["api.ts"])),
  )

  await f.user.click(viewed)
  expect(toggles("api.ts")).toEqual(["Hide api.ts"])
  await eventually(async () => expect((await f.pullRequest()).viewedPaths).toEqual(new Set()))
  await waitFor(() => expect(viewed.getAttribute("aria-busy")).toBe("false"))
})

it("announces a Tour that finishes writing, but not one already saved, cancelled or failed", async () => {
  const f = mount()
  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  const sidebar = await screen.findByRole("region", { name: "Saved Tour" })
  expect(screen.queryByRole("listitem", { name: "Tour ready" })).toBeNull()

  await f.user.click(within(sidebar).getByRole("button", { name: "Rewrite" }))
  await screen.findByText("Checking agent…")
  await f.user.click(screen.getByRole("button", { name: "Cancel" }))
  await within(sidebar).findByRole("button", { name: "Rewrite" })
  expect(screen.queryByRole("listitem", { name: "Tour ready" })).toBeNull()

  await f.user.click(within(sidebar).getByRole("button", { name: "Rewrite" }))
  await f.runners.refuse("failed", "The runner quit.")
  await screen.findByText("The runner quit.")
  expect(screen.queryByRole("listitem", { name: "Tour ready" })).toBeNull()

  await f.user.click(screen.getByRole("button", { name: "Try again" }))
  await f.runners.ready()
  await f.runners.answer({ intent: tour.intent, chapters: tour.chapters, unplacedFiles: [] })
  const toast = await findToast("Tour ready")
  expect(toast.textContent).toContain("2 Chapters")

  await f.user.click(within(toast).getByRole("button", { name: "Start reading" }))
  expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true")
  expect(screen.getByRole("button", { name: "Tour" }).getAttribute("aria-pressed")).toBe("true")
  await waitFor(() => expect(fileOrder()).toEqual(all))
})

const filesIn = (name: string) =>
  within(screen.getByRole("navigation", { name: `Files in ${name}` }))

const selected = (name: string) => filesIn(name).getByRole("button", { current: "location" })

it("keeps the selected file with its new Chapter when a rewrite finishes during reading", async () => {
  const f = mount()
  await f.user.click(await screen.findByRole("tab", { name: "Tour" }))
  await f.user.click(await screen.findByRole("button", { name: "Rewrite" }))
  await f.runners.ready()
  await openTourOrder(f.user)
  await f.user.click(filesIn("Greet by name").getByRole("button", { name: /greet.test.ts/ }))
  expect(selected("Greet by name").textContent).toContain("greet.test.ts")

  await f.runners.answer({
    intent: tour.intent,
    chapters: tour.chapters.toReversed(),
    unplacedFiles: [],
  })
  await waitFor(() => expect(fileOrder()[0]).toBe("api.ts"))
  expect(selected("Expose the greeting").textContent).toContain("api.ts")
  expect(selected("Greet by name").textContent).toContain("greet.test.ts")
})

it("reopens a viewed Chapter when the Tour overview's Before / after points into it", async () => {
  const f = mount({
    ...tour,
    beforeAfter: {
      title: "How a greeting is built",
      lines: [
        { depth: 0, text: "build the greeting", change: "unchanged", target: null },
        {
          depth: 1,
          text: "use the name",
          change: "added",
          target: { path: "greet.ts", side: "new", startLine: 1, endLine: 1 },
        },
      ],
    },
  })

  await openTourOrder(f.user)
  const overview = await screen.findByRole("region", { name: "Tour overview" })

  await f.user.click(
    await waitFor(() =>
      within(chapter("Greet by name")).getByRole("checkbox", {
        name: "Chapter viewed: Greet by name",
      }),
    ),
  )
  await within(changes()).findByRole("button", { name: /Greet by name/ })

  await f.user.click(within(overview).getByRole("button", { name: /use the name/ }))

  expect(
    await screen.findByRole("checkbox", { name: "Chapter viewed: Greet by name" }),
  ).toBeDefined()
})
