import { VIEWER } from "../../server/test/fakePullRequest"
import { expect, openPullRequest, startLineDraft, test } from "./glass"

const patch = "@@ -1,2 +1,3 @@\n hello\n+there\n world"

test("approves a PR with a Draft written on a diff line", async ({ github, window }) => {
  const pr = github.seedPullRequest({
    base: { sha: "b0", files: { "greet.ts": "hello\nworld\n" } },
    head: { sha: "h1", files: { "greet.ts": "hello\nthere\nworld\n" } },
    changedFiles: [{ path: "greet.ts", status: "modified", additions: 1, patch }],
  })

  await openPullRequest(window, pr)

  await window.getByRole("tab", { name: "Changes" }).click()
  const changes = window.getByRole("tabpanel", { name: "Changes" })
  await startLineDraft(changes, "there")
  const draft = changes.getByRole("textbox", { name: "Draft on greet.ts line +2" })
  await draft.fill("Why there?")
  await draft.press("Enter")
  await expect(changes.getByText("Saved privately")).toBeVisible()

  await window.setViewportSize({ width: 720, height: 480 })
  await window.getByRole("button", { name: /^Finish Review/ }).click()
  const finish = window.getByRole("dialog", { name: "Finish your Review" })
  const submit = finish.getByRole("button", { name: "Submit Review" })
  await expect(submit).toBeInViewport({ ratio: 1 })
  await expect(finish.getByText("Add a summary or a Draft.")).toBeHidden()
  await finish.getByRole("radio", { name: "Approve" }).check()
  await submit.click()
  await expect(window.getByText("Review submitted", { exact: true })).toBeVisible()

  expect(pr.pendingReview).toBeUndefined()
  expect(pr.reviews.map(({ author, state }) => ({ author, state }))).toEqual([
    { author: VIEWER.login, state: "APPROVED" },
  ])
  expect(
    pr.reviewThreads.map(({ path, line, comments }) => ({
      path,
      line,
      bodies: comments.map(({ bodyHtml }) => bodyHtml),
    })),
  ).toEqual([{ path: "greet.ts", line: 2, bodies: ["<p>Why there?</p>"] }])
})

test("reopens a selected file and retries a failed expansion without losing the patch", async ({
  github,
  window,
}) => {
  const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n") + "\n"

  const pr = github.seedPullRequest({
    base: { sha: "b0", files: { "notes.md": lines } },
    head: { sha: "h1", files: { "notes.md": lines.replace("line 20", "line twenty") } },
    changedFiles: [
      {
        path: "notes.md",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -19,3 +19,3 @@\n line 19\n-line 20\n+line twenty\n line 21",
      },
    ],
  })

  await openPullRequest(window, pr)
  await window.getByRole("tab", { name: "Changes" }).click()
  const changes = window.getByRole("tabpanel", { name: "Changes" })
  const row = window.getByRole("treeitem", { name: "notes.md" })
  await row.click()
  await changes.getByRole("button", { name: "Hide notes.md" }).click()
  await expect(changes.getByRole("button", { name: "Show notes.md" })).toBeVisible()
  await row.click()
  const edit = changes.getByText("line twenty", { exact: true })
  await expect(edit).toBeVisible()

  const expand = changes.locator("[data-expand-button]").first()
  github.failNextGraphQL({ type: "FORBIDDEN", message: "Read denied" })
  await expand.click()
  const failure = window.getByText("Couldn't expand notes.md", { exact: true })
  await expect(failure).toBeVisible()
  await expect(edit).toBeVisible()
  await expand.click()
  await expect(changes.getByText("line 5", { exact: true })).toBeVisible()
  await expect(failure).toHaveCount(0)
})

test("shows the whole last file at the end of a wrapped unified and split diff", async ({
  github,
  window,
}) => {
  const lines = Array.from({ length: 15 }, (_, index) => `line ${index + 1}`)
  const [context, ...added] = lines
  const paths = ["a.md", "b.md", "c.md"]
  const files = (contents: string) => Object.fromEntries(paths.map((path) => [path, contents]))

  const pr = github.seedPullRequest({
    base: { sha: "b0", files: files(`${context}\n`) },
    head: { sha: "h1", files: files(`${lines.join("\n")}\n`) },
    changedFiles: paths.map((path) => ({
      path,
      status: "modified",
      additions: added.length,
      patch: `@@ -1 +1,${lines.length} @@\n ${context}\n${added.map((line) => `+${line}`).join("\n")}`,
    })),
  })

  await openPullRequest(window, pr)
  await window.getByRole("tab", { name: "Changes" }).click()
  const changes = window.getByRole("tabpanel", { name: "Changes" })

  const hiddenBelowTheEnd = async () => {
    await changes.hover()
    await window.mouse.wheel(0, 10_000)
    const view = await changes.boundingBox()
    const lastFile = await changes.locator("diffs-container").last().boundingBox()

    if (view === null || lastFile === null) throw new Error("The diff isn't showing")

    return lastFile.y + lastFile.height - (view.y + view.height)
  }

  await expect(changes.getByText("line 15", { exact: true })).toHaveCount(paths.length)
  await expect(changes.getByText("line 1", { exact: true })).toHaveCount(paths.length)
  await expect.poll(hiddenBelowTheEnd).toBeCloseTo(0, 0)

  await changes.getByRole("button", { name: "Show split diffs" }).click()
  await expect(changes.getByText("line 1", { exact: true })).toHaveCount(paths.length * 2)
  await expect.poll(hiddenBelowTheEnd).toBeCloseTo(0, 0)
})
