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

  await window.getByRole("button", { name: /^Finish Review/ }).click()
  const finish = window.getByRole("dialog", { name: "Finish your Review" })
  await finish.getByRole("radio", { name: "Approve" }).check()
  await finish.getByRole("button", { name: "Submit Review" }).click()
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
