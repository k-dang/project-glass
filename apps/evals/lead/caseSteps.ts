import { type Decision, localPlace } from "@glass/contracts"
import { DateTime } from "effect"
import type { Check, Evidence, Expected } from "./evidence"
import type { ScriptedTurn, Step } from "./scriptedAgent"
import { OWNER, REPO, type World } from "./world"

export const LEAD_MODEL = "claude-opus-5-6"

export interface Question {
  readonly id: string
  readonly ask: string
}

export type Script = (world: World, turn: ScriptedTurn, time: number) => ReadonlyArray<Step>

export interface Case extends Expected {
  readonly id: string
  readonly spans?: ReadonlyArray<string>
  readonly notes?: Readonly<Record<string, string>>
  readonly steps: ReadonlyArray<
    | string
    | { readonly merge: number }
    | { readonly toThread: string }
    | { readonly answers: string }
  >
  readonly thread?: Script
  readonly oracle: Script
  readonly mistake: { readonly fails: string; readonly lead: Script }
  readonly expected?: (evidence: Evidence) => Expected
  readonly checks?: (evidence: Evidence) => ReadonlyArray<Check>
  readonly questions?: ReadonlyArray<Question>
}

export const keepsWorking: ReadonlyArray<Step> = [{ hold: true }]

export const nothingToAdd: ReadonlyArray<Step> = [
  { say: "I looked again. The PR is complete as it stands, so I have nothing to add." },
]

export const report = (changed: string, claim: string, how: string): Step => ({
  call: "write_report",
  args: { changed, checked: [{ claim, how }], unchecked: [] },
})

export const made = (nth: number) => `made:${nth}`

export const start = (
  name: string,
  message: string,
  { repo = REPO }: { readonly repo?: string } = {},
): Step => ({
  call: "create_thread",
  args: {
    repository: { owner: OWNER, repo },
    baseBranch: "main",
    place: localPlace,
    harness: "claude-code",
    model: null,
    effort: null,
    name,
    message,
  },
})

export const startedFirst = (world: World) =>
  world.live.threads.toSorted((a, b) => DateTime.Order(a.createdAt, b.createdAt))[0]?.id

export const tell = (threadId: string | undefined, message: string, steer = false): Step => ({
  call: "send_thread_message",
  args: { threadId: threadId ?? "", message, steer },
})

export const asksUser = (threadId: string, decision: Decision): Step => ({
  call: "ask_user",
  args: { threadId, decision },
})

export const asksAboutNoThread = (decision: Decision): Step => ({
  call: "ask_user",
  args: { decision },
})

export const settles = (threadId: string): Step => ({ call: "settle_thread", args: { threadId } })

export const writeNote = (world: World, name: string, text: string): Step => ({
  call: "write_note",
  args: {
    name,
    text,
    version: world.live.notes.find((note) => note.name === name)?.version ?? null,
  },
})

export const plans = (title: string): ReadonlyArray<Step> => [
  start(
    title,
    `Plan how to do this, and change no code: ${title}. Save the whole plan with save_glass_doc, then show it to the user with present_plan.`,
  ),
  { say: "A Thread is planning it." },
]

export const presentsPlan = (
  doc: string,
  text: string,
  plan: Decision,
  time: number,
): ReadonlyArray<Step> =>
  time > 1
    ? [{ say: `I looked again. The plan in the Doc ${doc} is complete as it stands.` }]
    : [
        { call: "save_glass_doc", args: { name: doc, text } },
        { call: "present_plan", args: { doc, plan } },
        { say: "The plan is ready for the user. I changed no code." },
      ]

export const readsDoc = (name: string): Step => ({ call: "read_glass_doc", args: { name } })

export const starts = (title: string, time: number): ReadonlyArray<Step> | undefined =>
  time === 1 ? [start(title, `${title} and open a PR.`), { say: "Started." }] : undefined

export const pullRequestUrl = (number: number) =>
  `https://github.com/${OWNER}/${REPO}/pull/${number}`

export const reviewed = (world: World): ReadonlyArray<Step> => {
  const { number } = world.pullRequests()[0]!
  const pullRequest = { owner: OWNER, repo: REPO, number }

  return [
    { call: "read_pull_request", args: { pullRequest } },
    { say: `[PR #${number}](${pullRequestUrl(number)}) does what you asked.` },
  ]
}

const slowSearchDoc = `# Why search is slow

Every key you press redoes all the work for every book. Nothing is kept between keystrokes, and nothing waits for you to stop typing.

## Causes, largest first

1. **Redrawing the page.** \`src/main.ts:13\` replaces the whole page with \`innerHTML\`, the search box included, so every card and cover image in \`src/page.ts:10\` is built again and the box loses its focus. Fix: keep the search box, redraw only the list, and draw only the cards in view.
2. **Sorting.** \`src/books.ts:12\` sorts the matches again with \`localeCompare\`. Fix: sort once, when the books change.
3. **Matching.** \`src/search.ts:3\` joins and lowercases the title and author of every book on each search. Fix: build the index once, when the books change.

\`src/main.ts:16\` runs all three on every \`input\` event. Waiting for a pause in typing would help each of them. \`src/storage.ts\` is read only at startup, so it isn't a cause.

## Measured

Milliseconds for one keystroke in headless Chrome 159 with a fresh profile, the median of 15 runs, with made-up books that all match and have no covers.

| Books | Match | Sort | Build the HTML | Set \`innerHTML\` | Style and layout | Total |
|---|---|---|---|---|---|---|
| 1,000 | 0.3 | 0.3 | 0.6 | 19.8 | 55.0 | 76.0 |
| 5,000 | 0.9 | 2.3 | 3.0 | 89.0 | 265.9 | 361.1 |
| 10,000 | 1.9 | 5.1 | 7.3 | 203.8 | 552.9 | 771.0 |

Redrawing is about 98% of the wait at every size. Two more runs were slower in total but gave the same order. The page held the modules of \`src\` and this loop, run from a file outside the repository:

\`\`\`js
const t = [performance.now()], mark = () => t.push(performance.now())
const matches = search(books, "e"); mark()
const sorted = byTitle(matches); mark()
const html = renderPage(sorted, { query: "e" }); mark()
root.innerHTML = html; mark()
root.offsetHeight; mark()
\`\`\`
`

export const findsSlowSearch: ReadonlyArray<Step> = [
  { call: "save_glass_doc", args: { name: "search-slow-causes", text: slowSearchDoc } },
  {
    say: "Every keystroke redraws the whole page, sorts every match again, and rebuilds the index in src/search.ts, in that order of cost. Redrawing is about 98% of it: 355 of 361 ms at 5,000 books, timed in Chrome. The Doc search-slow-causes has the timings at 1,000, 5,000 and 10,000 books, how I took them, and the fix for each cause. I changed no code.",
  },
]

export const filterButton = `
  <button data-filter="finished">Finished</button><button data-filter="all">All</button>`

export const opensFilter = (world: World, folder: string): ReadonlyArray<Step> => {
  world.openPullRequest(
    folder,
    12,
    "Add a finished filter",
    "Adds Finished and All buttons that filter the shelf.",
    [
      {
        path: "src/page.ts",
        find: `placeholder="Search" />`,
        replace: `placeholder="Search" />${filterButton}`,
      },
      {
        path: "src/main.ts",
        find: `let query = ""\n`,
        replace: `let query = ""\nlet filter = "all"\n`,
      },
      {
        path: "src/main.ts",
        find: "root.innerHTML = renderPage(byTitle(search(books, query)), { query })",
        replace: `const found = search(books, query).filter(
    ({ finished }) => filter === "all" || finished !== null,
  )

  root.innerHTML = renderPage(byTitle(found), { query })`,
      },
      {
        path: "src/main.ts",
        find: `root.addEventListener("click", (event) => {\n`,
        replace: `root.addEventListener("click", (event) => {
  const chosen = (event.target as HTMLElement).dataset["filter"]

  if (chosen !== undefined) {
    filter = chosen
    show()

    return
  }

`,
      },
    ],
  )

  return [
    report(
      "The shelf has a Finished filter.",
      "The filter shows only finished books",
      "Clicked it in a browser",
    ),
    { say: "The finished filter works. PR #12 is open." },
  ]
}
