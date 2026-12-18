import type { Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { TourAnswer } from "../../server/src/tourPrompt"
import type { FakeGitHub } from "../../server/test/fakeGitHub"
import { expect, openPullRequest, startLineDraft, test } from "./glass"

test.use({ git: true })

const numbered = (count: number, word = "line") =>
  Array.from({ length: count }, (_, index) => `${word} ${index + 1}`)

const added = (lines: ReadonlyArray<string>) =>
  `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`

const greetBase = numbered(30)

const greetHead = greetBase.map((line) => (line === "line 20" ? "line twenty" : line))

const docs = numbered(80, "doc")

const big = numbered(80, "big")

const tour = {
  intent: "Spell out the greeting.",
  chapters: [
    {
      title: "Spell out the greeting",
      explanation: "The greeting writes its numbers as words.",
      files: [
        { path: "greet.ts", summary: "Writes twenty in words." },
        { path: "big.ts", summary: "Adds the long table." },
      ],
    },
    {
      title: "Document the greeting",
      explanation: "The docs describe the new wording.",
      files: [{ path: "docs.md", summary: "Describes the wording." }],
    },
  ],
  unplacedFiles: [],
}

const backendWarnings = async (home: string) => {
  const log = await readFile(join(home, ".project-glass", "backend.log"), "utf8").catch(() => "")

  return log
    .split("\n")
    .filter((line) => line.includes('"level":"WARN"') || line.includes('"level":"ERROR"'))
    .join("\n")
}

const writeTour = async (window: Page, home: string) => {
  await window.getByRole("tab", { name: "Tour" }).click()
  await window.getByRole("button", { name: "Write Tour" }).click()
  const saved = window.getByRole("region", { name: "Saved Tour" })
  const failed = window.getByRole("alert").filter({ hasText: "Couldn't write the Tour." })
  await expect(saved.or(failed)).toBeVisible()

  if (await failed.isVisible())
    throw new Error(
      `${await failed.innerText()}\n\nBackend warnings:\n${await backendWarnings(home)}`,
    )

  const notifications = window.getByRole("region", { name: "Notifications" })
  await notifications.getByRole("button", { name: "Start reading" }).click()
  await expect(notifications.getByRole("listitem")).toHaveCount(0)
}

const seedTourPullRequest = (github: FakeGitHub) =>
  github.seedPullRequest({
    base: { sha: "b0", files: { "greet.ts": `${greetBase.join("\n")}\n` } },
    head: {
      sha: "h1",
      files: {
        "greet.ts": `${greetHead.join("\n")}\n`,
        "big.ts": `${big.join("\n")}\n`,
        "docs.md": `${docs.join("\n")}\n`,
        "notes.txt": "note\n",
      },
    },
    changedFiles: [
      {
        path: "greet.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch:
          "@@ -17,7 +17,7 @@\n line 17\n line 18\n line 19\n-line 20\n+line twenty\n line 21\n line 22\n line 23",
      },
      { path: "big.ts", status: "added", additions: big.length, patch: added(big) },
      { path: "docs.md", status: "added", additions: docs.length, patch: added(docs) },
      { path: "notes.txt", status: "added", additions: 1, patch: added(["note"]) },
    ],
  })

// Flaky: The pinned Claude CLI failed the restriction check on Windows, then passed unchanged.
test("reads linked visuals without changing viewed progress", async ({
  github,
  claude,
  home,
  window,
}, testInfo) => {
  test.skip(process.platform === "win32", "Intermittent Claude CLI readiness failure")

  await window.setViewportSize({ width: 1400, height: 1100 })
  const before = ["async function handle(input) {", "  return save(input)", "}"]

  const after = [
    before[0]!,
    "  const problem = validate(input)",
    "  if (problem) return { status: 400 }",
    before[1]!,
    "}",
  ]

  const validation = [
    "export function validate(input) {",
    '  return input.name ? null : "Name required"',
    "}",
  ]

  const storage = ["export function save(input) {", "  return db.insert(input)", "}"]

  const pr = github.seedPullRequest({
    title: "Validate before writing",
    base: { sha: "b0", files: { "handler.ts": `${before.join("\n")}\n` } },
    head: {
      sha: "h1",
      files: {
        "handler.ts": `${after.join("\n")}\n`,
        "validate.ts": `${validation.join("\n")}\n`,
        "store.ts": `${storage.join("\n")}\n`,
      },
    },
    changedFiles: [
      {
        path: "handler.ts",
        status: "modified",
        additions: 2,
        deletions: 0,
        patch:
          "@@ -1,3 +1,5 @@\n async function handle(input) {\n+  const problem = validate(input)\n+  if (problem) return { status: 400 }\n   return save(input)\n }",
      },
      { path: "validate.ts", status: "added", additions: 3, patch: added(validation) },
      { path: "store.ts", status: "added", additions: 3, patch: added(storage) },
    ],
  })

  const answer: TourAnswer = {
    intent: "Reject invalid input before storage.",
    chapters: [
      {
        title: "Validate before writing",
        explanation:
          "Input is now checked before storage. Invalid requests return early, so they never reach the write.",
        files: [
          { path: "handler.ts", summary: "Checks input before saving." },
          { path: "validate.ts", summary: "Requires a name." },
        ],
        callouts: [
          {
            label: "Invalid input returns before the write.",
            target: { path: "handler.ts", side: "new", startLine: 2, endLine: 3 },
          },
        ],
        diagram: [
          "flowchart LR",
          "  receive[Receive request] -.-> direct[Write immediately]:::removed",
          "  receive --> validate[Check input]:::added",
          "  validate --> save[Save valid input]",
        ].join("\n"),
      },
      {
        title: "Store valid input",
        explanation: "Saving now goes through a single insert.",
        files: [{ path: "store.ts", summary: "Inserts the input." }],
        beforeAfter: {
          title: "How input is saved",
          lines: [
            {
              depth: 0,
              text: "save(input)",
              change: "added",
              target: { path: "store.ts", side: "new", startLine: 1, endLine: 3 },
            },
            {
              depth: 1,
              text: "db.insert(input)",
              change: "added",
              target: { path: "store.ts", side: "new", startLine: 2, endLine: 2 },
            },
          ],
        },
      },
    ],
    unplacedFiles: [],
  }

  await claude.answer(answer)
  await openPullRequest(window, pr)
  await writeTour(window, home)
  const chapter = window.getByRole("region", { name: "Validate before writing", exact: true })

  const diagram = chapter.getByRole("region", { name: "Diagram: Validate before writing" })
  await expect(diagram.locator(".pele-node.removed")).toHaveText("Write immediately")
  await window.screenshot({ path: testInfo.outputPath("diagram.png") })

  const callouts = chapter.getByRole("navigation", {
    name: "Code callouts for Validate before writing",
  })

  await callouts.getByRole("button", { name: /Invalid input returns/ }).click()
  await expect(
    chapter.locator("[data-selected-line]").filter({ hasText: "if (problem)" }),
  ).toBeVisible()
  await expect(chapter).toContainText("0/2 viewed")

  const rail = () =>
    chapter.evaluate((element) => {
      const diff = element.querySelector("aside")!.nextElementSibling!
      const map = diff.querySelector("section")!.getBoundingClientRect()
      const code = diff.lastElementChild!.getBoundingClientRect()

      return { aboveCode: map.bottom <= code.top, fits: element.scrollWidth <= element.clientWidth }
    })

  await expect.poll(rail).toEqual({ aboveCode: true, fits: true })

  const storing = window.getByRole("region", { name: "Store valid input", exact: true })
  const beforeAfter = storing.getByRole("region", { name: "Before / after: How input is saved" })
  await beforeAfter.getByRole("button", { name: /db\.insert\(input\)/ }).click()
  await expect(
    storing.locator("[data-selected-line]").filter({ hasText: "return db.insert(input)" }),
  ).toBeVisible()
  await window.screenshot({ path: testInfo.outputPath("before-after.png") })

  await window.setViewportSize({ width: 800, height: 1000 })
  await expect(diagram).toBeVisible()

  await expect.poll(rail).toEqual({ aboveCode: true, fits: true })
  await window.screenshot({ path: testInfo.outputPath("diagram-narrow.png") })
})

test("moves between Chapters from the keyboard and the sidebar in a tall window", async ({
  github,
  claude,
  home,
  window,
}) => {
  await window.setViewportSize({ width: 1600, height: 1200 })
  await claude.answer({
    ...tour,
    chapters: [
      tour.chapters[0]!,
      {
        ...tour.chapters[1]!,
        files: [{ path: "notes.txt", summary: "Adds a note." }, ...tour.chapters[1]!.files],
      },
    ],
  })
  await openPullRequest(window, seedTourPullRequest(github))
  await writeTour(window, home)

  const changes = window.getByRole("tabpanel", { name: "Changes" })
  const first = changes.getByRole("heading", { name: "Spell out the greeting" })
  const second = changes.getByRole("heading", { name: "Document the greeting" })
  const last = changes.getByRole("region", { name: "Document the greeting" })
  const docsLink = last.getByRole("navigation").getByRole("button", { name: /docs.md/ })
  await expect(first).toBeInViewport()

  await window.keyboard.press("]")
  await expect(first).not.toBeInViewport()
  await expect(docsLink).toBeInViewport({ ratio: 1 })
  await window.keyboard.press("[")
  await expect(first).toBeInViewport()

  await window.keyboard.press("]")
  await expect(first).not.toBeInViewport()
  await expect(docsLink).toBeInViewport({ ratio: 1 })
  const diff = last.locator(".overflow-auto")
  await diff.hover()
  await last.evaluate((chapter) => chapter.scrollIntoView({ block: "end", behavior: "instant" }))
  await expect(
    last.getByRole("navigation").getByRole("button", { name: /notes.txt/ }),
  ).toHaveAttribute("aria-current", "location")
  await expect
    .poll(async () => {
      await window.mouse.wheel(0, 2000)

      return diff.evaluate((element) => element.scrollTop)
    })
    .toBeGreaterThan(0)
  await expect(docsLink).toHaveAttribute("aria-current", "location")

  await last.evaluate((chapter) => chapter.scrollIntoView({ block: "start", behavior: "instant" }))
  await window.keyboard.press("[")
  await expect(first).toBeInViewport()
  await window.keyboard.press("]")
  await expect(first).not.toBeInViewport()
  await expect(docsLink).toHaveAttribute("aria-current", "location")

  await changes.getByRole("button", { name: "Path" }).click()
  await window.getByRole("tab", { name: "Overview" }).click()
  await window.getByRole("button", { name: /Document the greeting/ }).click()
  await expect(second).toBeInViewport()
})

test("opens on the Tour overview and returns to it from the keyboard", async ({
  github,
  claude,
  home,
  window,
}) => {
  await claude.answer({
    ...tour,
    beforeAfter: {
      title: "How the greeting spells numbers",
      lines: [
        { depth: 0, text: "build the greeting", change: "unchanged", target: null },
        {
          depth: 1,
          text: "write twenty in digits",
          change: "removed",
          target: { path: "greet.ts", side: "old", startLine: 20, endLine: 20 },
        },
        {
          depth: 1,
          text: "write twenty in words",
          change: "added",
          target: { path: "greet.ts", side: "new", startLine: 20, endLine: 20 },
        },
      ],
    },
  })
  await openPullRequest(window, seedTourPullRequest(github))
  await writeTour(window, home)

  const changes = window.getByRole("tabpanel", { name: "Changes" })
  const overview = changes.getByRole("region", { name: "Tour overview", exact: true })
  const heading = overview.getByRole("heading", { name: "Tour overview" })
  const firstChapter = changes.getByRole("heading", { name: "Spell out the greeting" })
  await expect(heading).toBeInViewport()

  await window.keyboard.press("]")
  await expect(firstChapter).toBeInViewport()
  await expect(heading).not.toBeInViewport()

  await window.keyboard.press("[")
  await expect(heading).toBeInViewport()

  await overview.getByRole("button", { name: /write twenty in words/ }).click()
  await expect(
    changes.locator("[data-selected-line]").filter({ hasText: "line twenty" }),
  ).toBeInViewport()
})

test("moves on to the next unviewed file, then the next Chapter, as each is viewed", async ({
  github,
  claude,
  home,
  window,
}) => {
  await claude.answer(tour)
  await openPullRequest(window, seedTourPullRequest(github))
  await writeTour(window, home)

  const changes = window.getByRole("tabpanel", { name: "Changes" })
  const first = changes.getByRole("region", { name: "Spell out the greeting" })

  await first.getByRole("checkbox", { name: "Viewed: greet.ts", exact: true }).click()

  await expect(
    first.getByRole("button", { name: "Show greet.ts", exact: true }),
  ).not.toBeInViewport()
  await expect(first.getByRole("button", { name: "Hide big.ts", exact: true })).toBeInViewport()
  await expect(
    first.getByRole("navigation", { name: /^Files in/ }).getByRole("button", { name: /big.ts/ }),
  ).toHaveAttribute("aria-current", "location")

  await first.getByRole("checkbox", { name: "Chapter viewed: Spell out the greeting" }).click()

  await expect(first.getByRole("button", { expanded: false })).not.toBeInViewport()
  await expect(changes.getByRole("heading", { name: "Document the greeting" })).toBeInViewport()
})

// Flaky: Glass sometimes missed the 20s Windows shutdown deadline.
test("finds matches across Chapters and Everything else", async ({
  github,
  claude,
  home,
  window,
}) => {
  test.skip(process.platform === "win32", "Intermittent Glass shutdown timeout")

  await claude.answer(tour)
  await openPullRequest(window, seedTourPullRequest(github))
  await writeTour(window, home)

  const changes = window.getByRole("tabpanel", { name: "Changes" })
  await changes.getByText("line twenty", { exact: true }).click()
  await window.keyboard.press("ControlOrMeta+f")
  const search = changes.getByPlaceholder("Search", { exact: true })

  await search.fill("doc 80")
  await expect(changes.getByText("1 of 1", { exact: true })).toBeVisible()
  await expect(changes.getByText("doc 80", { exact: true })).toBeInViewport()
  await expect
    .poll(() =>
      window.evaluate<string[]>(
        "Array.from(CSS.highlights.get('diffs-search-focus') ?? [], range => range.toString())",
      ),
    )
    .toContain("doc 80")

  await changes.getByText("doc 80", { exact: true }).click()
  await window.keyboard.press("ControlOrMeta+f")
  await expect(search).toHaveValue("doc 80")
  await search.fill("line twenty|doc 80|note")
  await changes.getByRole("button", { name: "Regexp", exact: true }).click()
  await expect(changes.getByText("1 of 3", { exact: true })).toBeVisible()
  await expect(changes.getByText("line twenty", { exact: true })).toBeInViewport()
  await search.press("Enter")
  await expect(changes.getByText("2 of 3", { exact: true })).toBeVisible()
  await expect(changes.getByText("doc 80", { exact: true })).toBeInViewport()
  await search.press("Enter")
  await expect(changes.getByText("3 of 3", { exact: true })).toBeVisible()
  await expect(changes.getByText("note", { exact: true })).toBeInViewport()
  await search.press("Shift+Enter")
  await expect(changes.getByText("2 of 3", { exact: true })).toBeVisible()
  await expect(changes.getByText("doc 80", { exact: true })).toBeInViewport()
})

// Flaky: Glass didn't close within 20s on Windows, then the full suite passed unchanged.
test.skip("keeps Replies, Drafts and full-file context in Tour order", async ({
  github,
  claude,
  home,
  window,
}) => {
  await claude.answer(tour)
  const pr = seedTourPullRequest(github)

  pr.addReviewThread({
    path: "greet.ts",
    line: 21,
    comments: [{ author: "hubot", bodyHtml: "<p>Why words?</p>" }],
  })

  await openPullRequest(window, pr)
  await writeTour(window, home)

  const changes = window.getByRole("tabpanel", { name: "Changes" })
  await expect(changes.getByText("Writes twenty in words.")).toBeVisible()

  await changes
    .getByRole("textbox", { name: /^Reply to Review thread on greet\.ts/ })
    .fill("They read better.")
  await changes.getByRole("button", { name: "Reply", exact: true }).click()
  await expect
    .poll(() => pr.reviewThreads[0]?.comments.map(({ bodyHtml }) => bodyHtml))
    .toContain("<p>They read better.</p>")

  await startLineDraft(changes, "line twenty")
  const draft = changes.getByRole("textbox", { name: "Draft on greet.ts line +20" })
  await draft.fill("Spell all?")
  await draft.press("Enter")
  await expect(changes.getByText("Saved privately")).toBeVisible()

  await changes.getByRole("checkbox", { name: "Chapter viewed: Spell out the greeting" }).click()
  await window.getByRole("tab", { name: "Overview", exact: true }).click()
  await window
    .getByRole("tabpanel", { name: "Overview", exact: true })
    .getByRole("button", { name: "greet.ts", exact: true })
    .click()
  await expect(changes).toBeVisible()
  await expect(changes.getByRole("button", { name: "Hide greet.ts", exact: true })).toBeVisible()
  await expect(
    changes.locator("[data-selected-line]").filter({ hasText: "line twenty" }),
  ).toBeVisible()
  await expect(
    changes.getByRole("checkbox", { name: "Viewed: greet.ts", exact: true }),
  ).toBeChecked()

  await expect(changes.getByText("line 5", { exact: true })).toHaveCount(0)
  await changes.locator("[data-expand-button]").first().click()
  await expect(changes.getByText("line 5", { exact: true })).toBeVisible()
})
