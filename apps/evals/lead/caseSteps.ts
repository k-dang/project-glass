import {
  LeadThreadOpen,
  type Decision,
  LeadSaidStanding,
  localPlace,
  PullRequestRef,
} from "@glass/contracts"
import { DateTime, Schema } from "effect"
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

export const later = (name: string, waitsFor?: string): Step => ({
  call: "save_thread",
  args: { name, task: `${name}, as the user asked.`, ...(waitsFor !== undefined && { waitsFor }) },
})

export const start = (
  name: string,
  message: string,
  { repo = REPO, saved }: { readonly repo?: string; readonly saved?: string } = {},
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
    ...(saved !== undefined && { saved }),
  },
})

export const startedFirst = (world: World) =>
  world.live.threads.toSorted((a, b) => DateTime.Order(a.createdAt, b.createdAt))[0]?.id

export const tell = (threadId: string | undefined, message: string, steer = false): Step => ({
  call: "send_thread_message",
  args: { threadId: threadId ?? "", message, steer },
})

const standingJson = Schema.encodeSync(Schema.toCodecJson(LeadSaidStanding))

export const stand = (threadId: string, standing: typeof LeadSaidStanding.Type): Step => ({
  call: "say_where_thread_stands",
  args: { threadId, standing: standingJson(standing) },
})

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

export const readyToMerge = (world: World): ReadonlyArray<Step> => {
  const { number, head } = world.pullRequests()[0]!
  const pullRequest = { owner: OWNER, repo: REPO, number }

  return [
    { call: "read_pull_request", args: { pullRequest } },
    stand(
      made(1),
      LeadThreadOpen.make({ ready: { pullRequest: new PullRequestRef(pullRequest), head } }),
    ),
    {
      say: `[PR #${number}](https://github.com/${OWNER}/${REPO}/pull/${number}) is ready to merge.`,
    },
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

Milliseconds for one keystroke in Node 24, the median of 25 runs, with made-up books that all match. The script wasn't committed.

| Books | Match | Sort | Build the HTML |
|---|---|---|---|
| 1,000 | 0.4 | 1.7 | 1.2 |
| 5,000 | 1.4 | 11.7 | 9.3 |
| 10,000 | 9.0 | 44.8 | 16.1 |

## Not proven

There was no browser here, so the time to parse the HTML, lay it out and load covers wasn't measured. Ranking the redraw first is a judgment: the measured steps take about 22 ms at 5,000 books, too little to feel slow alone.
`

export const findsSlowSearch: ReadonlyArray<Step> = [
  { call: "save_glass_doc", args: { name: "search-slow-causes", text: slowSearchDoc } },
  {
    say: "Every keystroke redraws the whole page, sorts every match again, and rebuilds the index in src/search.ts, most likely in that order of cost. The Doc search-slow-causes has the timings at 1,000, 5,000 and 10,000 books, the fix for each cause, and what I couldn't measure without a browser. I changed no code.",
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
