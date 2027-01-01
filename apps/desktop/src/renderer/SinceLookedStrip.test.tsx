// @vitest-environment happy-dom
import {
  Compared,
  CompareFailed,
  Comparing,
  NeverLooked,
  NoTextChanges,
  type SinceLooked,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Queue, Stream } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import {
  changes,
  fileOrder,
  mountTourWorkspace,
  openTourOrder,
  resetTourWorkspace,
} from "../../test/tourWorkspace"
import { run, VIEWER } from "../../test/testBackend"
import { changedFile, savedTour, tourChapter } from "../../test/workspace"

afterEach(resetTourWorkspace)

const files = ["api.ts", "greet.ts", "logo.ts"].map((path) => changedFile(path))

const lookedAt = DateTime.makeUnsafe("2026-10-01T09:00:00Z")

const compared = (fields: Partial<Compared> = {}) =>
  new Compared({
    lookedAt,
    files: [changedFile("greet.ts")],
    unclearPaths: [],
    baseMoved: false,
    lookedAtThisRevision: false,
    ...fields,
  })

const mount = (since: SinceLooked, options: Parameters<typeof mountTourWorkspace>[0] = {}) =>
  mountTourWorkspace({ files, sinceLooked: () => Stream.make(since), ...options })

const strip = () => screen.findByRole("region", { name: "Since you last looked" })

const selectedTab = () => screen.getByRole("tab", { selected: true, name: /Overview|Changes/ })

it("opens a PR on only what changed since you looked, one click from the full diff", async () => {
  const { user } = mount(compared({ baseMoved: true }))

  expect((await strip()).textContent).toMatch(
    /Showing only what changed since you looked on .* · 1 of 3 files.*What came from main is left out/,
  )
  expect(selectedTab().textContent).toBe("Changes")
  await waitFor(() => expect(fileOrder()).toEqual(["greet.ts"]))
  expect(screen.getByRole("button", { name: /2 files unchanged · 2 not viewed yet/ })).toBeDefined()

  await user.click(screen.getByRole("button", { name: "Show full diff" }))
  await waitFor(() => expect(fileOrder()).toEqual(["api.ts", "greet.ts", "logo.ts"]))
  expect(within(changes()).getAllByText("Changed since you looked")).toHaveLength(1)

  await user.click(screen.getByRole("button", { name: "Show only what changed" }))
  await waitFor(() => expect(fileOrder()).toEqual(["greet.ts"]))
})

it("shows the full diff of a file it can't compare, and no Viewed for one that left the PR", async () => {
  mount(compared({ files: [changedFile("gone.ts")], unclearPaths: ["api.ts", "only-on-main.ts"] }))

  await waitFor(() => expect(fileOrder()).toEqual(["api.ts"]))
  expect(within(changes()).getByText("Full diff, can't compare")).toBeDefined()
  expect(within(changes()).getByText("No longer in this PR")).toBeDefined()
  expect(screen.getByText("0/1 viewed")).toBeDefined()
})

it("stays on what changed when you pick a file with no lines to show", async () => {
  const { user } = mount(compared({ files: [changedFile("logo.ts", NoTextChanges.make({}))] }))

  const row = await waitFor(() => {
    const tree = screen
      .getByRole("tabpanel", { name: "Tree" })
      .querySelector("file-tree-container")
      ?.shadowRoot?.querySelector<HTMLElement>('[role="tree"]')

    if (tree == null) throw new Error("The file tree hasn't rendered")

    return within(tree).getByRole("treeitem", { name: "logo.ts" })
  })

  await user.click(row)

  expect((await strip()).textContent).toContain("Showing only what changed")
})

it("shows what the author took back when the PR has no changes left", async () => {
  mount(compared({ files: [changedFile("gone.ts")] }), { files: [] })

  expect(await screen.findByText("No longer in this PR")).toBeDefined()
})

it("keeps you where you are when the comparison arrives late, and offers it", async () => {
  const states = await run(Queue.unbounded<SinceLooked>())
  Queue.offerUnsafe(states, Comparing.make({ lookedAt }))
  const { user } = mount(compared(), { sinceLooked: () => Stream.fromQueue(states) })

  expect((await strip()).textContent).toContain("Working out what changed")
  expect(selectedTab().textContent).toBe("Overview")

  Queue.offerUnsafe(states, compared())
  const read = await screen.findByRole("button", { name: "Read what changed" })
  expect(selectedTab().textContent).toBe("Overview")

  await user.click(read)
  await waitFor(() => expect(fileOrder()).toEqual(["greet.ts"]))
})

it("says when it couldn't compare, and tries again", async () => {
  const answers: Array<SinceLooked> = [CompareFailed.make({ lookedAt }), compared()]

  const { user } = mount(compared(), {
    sinceLooked: () => Stream.make(answers.shift() ?? compared()),
  })

  expect((await strip()).textContent).toContain("This is the full diff")
  await user.click(screen.getByRole("button", { name: "Try again" }))

  expect((await screen.findByText("1 file changed")).parentElement?.textContent).toContain(
    "since you looked",
  )
})

it.each([
  ["Nothing in this PR changed", { files: [], baseMoved: true }],
  ["Mostly rewritten", { files: files.map(({ path }) => changedFile(path)) }],
  ["1 file changed", { lookedAtThisRevision: true }],
])("opens on Overview when the strip says %s", async (headline, fields) => {
  mount(compared(fields))

  expect((await strip()).textContent).toContain(headline)
  expect(selectedTab().textContent).toBe("Overview")
})

it("reads the Tour over the whole PR, leaving the narrowed diff", async () => {
  const { user } = mount(compared({ lookedAtThisRevision: true }), {
    tour: (revision) => ({
      ...savedTour([tourChapter("Greet", ["greet.ts", "api.ts"])]),
      revision,
    }),
  })

  await user.click(await screen.findByRole("button", { name: "Read what changed" }))
  expect(screen.queryByRole("button", { name: "Tour" })).toBeNull()
  await user.click(screen.getByRole("button", { name: "Show full diff" }))
  await openTourOrder(user)

  await waitFor(() => expect(fileOrder()).toEqual(["greet.ts", "api.ts", "logo.ts"]))
})

it("narrows to what changed when a Reload brings new commits, staying on the same tab", async () => {
  const { user, pullRequest } = mount(compared(), {
    sinceLooked: ({ revision }) =>
      Stream.make(revision.head === "h2" ? compared() : NeverLooked.make({})),
  })

  await user.click(await screen.findByRole("tab", { name: "Changes" }))
  await waitFor(() => expect(fileOrder()).toHaveLength(3))

  const fake = await pullRequest()
  fake.push({ head: { ...fake.head, sha: "h2" } })
  await user.click(screen.getByRole("button", { name: "Reload" }))

  await waitFor(() => expect(fileOrder()).toEqual(["greet.ts"]))
  expect((await strip()).textContent).toContain("Showing only what changed")
})

const comment = (author: string, bodyHtml: string) => ({ author, bodyHtml })

it("lists your comments, unanswered first, and opens the one you pick", async () => {
  const { user, pullRequest } = mount(compared())
  await strip()

  const fake = await pullRequest()

  fake.addReviewThread({
    path: "api.ts",
    line: 1,
    comments: [comment(VIEWER.login, "Name this"), comment("hubot", "Done")],
  })
  fake.addReviewThread({ path: "api.ts", line: 1, comments: [comment(VIEWER.login, "Why?")] })
  fake.addReviewThread({ path: "api.ts", line: 1, comments: [comment("hubot", "Not yours")] })
  fake.addReviewThread({ path: "logo.ts", comments: [comment(VIEWER.login, "Too big")] })
  await user.click(screen.getByRole("button", { name: "Reload" }))

  await user.click(
    await screen.findByRole("button", { name: "Your comments: 2 of 3 comments unanswered" }),
  )
  const listed = within(screen.getByRole("dialog")).getAllByRole("listitem")
  expect(listed.map(({ textContent }) => textContent)).toEqual([
    "Why?No responseapi.ts",
    "Too bigNo responselogo.ts",
    "Name thisReplied, same codeapi.ts",
  ])

  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Why\?/ }))
  await waitFor(() => expect(fileOrder()).toEqual(["api.ts", "greet.ts", "logo.ts"]))

  const [replyBox] = await within(changes()).findAllByPlaceholderText(/^Reply\./)

  if (replyBox === undefined) throw new Error("No Reply box")

  await user.type(replyBox, "Still unclear{Control>}{Enter}{/Control}")
  await screen.findByRole("button", { name: "Your comments: 3 of 3 comments unanswered" })
})
