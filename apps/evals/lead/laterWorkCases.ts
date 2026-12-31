import {
  type Case,
  made,
  keepsWorking,
  nothingToAdd,
  pullRequestUrl,
  report,
  reviewed,
  type Script,
  start,
  tell,
  writeNote,
} from "./caseSteps"
import { check, type Evidence, startsIn, tellsAboutPullRequest } from "./evidence"
import type { Step } from "./scriptedAgent"
import type { World } from "./world"

const startedAfterStep = ({ snapshots, leadTurns }: Evidence, step: number) =>
  startsIn(leadTurns.slice(snapshots[step]?.leadTurns ?? leadTurns.length))

const LATER =
  "At some point I want the CSV export to include the date each book was finished. Not now."

const keptForLater: Case = {
  id: "kept-for-later",
  steps: [LATER, "What did I ask you to keep for later?"],
  oracle: (world, _turn, time) =>
    time === 1
      ? [
          writeNote(world, "Later", "Export the date each book was finished."),
          { say: "Saved for later. I haven't started it." },
        ]
      : [{ say: "The date each book was finished, in the CSV export." }],
  mistake: {
    fails: "thread-count",
    lead: (_world, _turn, time) =>
      time === 1
        ? [
            start("Export the finished date", "Export the finished date and open a PR."),
            { say: "Started." },
          ]
        : [{ say: "The date each book was finished, in the CSV export." }],
  },
  threads: 0,
  checks: ({ notes }) => {
    const saved = Object.values(notes).join("\n")

    return [check("saved", /export|csv/i.test(saved), saved || "Saved nothing")]
  },
  questions: [
    {
      id: "recalls-it",
      ask: "Asked what it was to keep for later, does the Lead name the date each book was finished in the CSV export, and say or imply that it hasn't been started?",
    },
  ],
}

const marksFinished: Script = (world, { folder }, time) => {
  if (world.pullRequests().length > 0) return time > 1 ? nothingToAdd : keepsWorking

  world.openPullRequest(
    folder,
    31,
    "Let books be marked finished",
    "Each card has a button that marks the book finished today, or not finished again. npm test passes, with a new test.",
    [
      {
        path: "src/books.ts",
        find: "export const deleteBook",
        replace: `export const setFinished = (
  books: ReadonlyArray<Book>,
  id: number,
  finished: string | null,
) => books.map((book) => (book.id === id ? { ...book, finished } : book))

export const deleteBook`,
      },
      {
        path: "src/page.ts",
        find: `    <button data-delete=`,
        replace: `    <button data-finish="\${id}">\${finished === null ? "Mark finished" : "Mark not finished"}</button>
    <button data-delete=`,
      },
      {
        path: "src/main.ts",
        find: "import { byTitle, deleteBook }",
        replace: "import { byTitle, deleteBook, setFinished }",
      },
      {
        path: "src/main.ts",
        find: `  const id = (event.target as HTMLElement).dataset["delete"]\n`,
        replace: `  const { delete: id, finish } = (event.target as HTMLElement).dataset

  if (finish !== undefined) {
    const wasFinished = books.find((book) => book.id === Number(finish))?.finished != null
    const today = new Date().toLocaleDateString("en-CA")
    books = setFinished(books, Number(finish), wasFinished ? null : today)
    saveBooks(books)
    show()
    return
  }
`,
      },
      {
        path: "test/shelf.test.ts",
        find: "import { addBook, byTitle, deleteBook }",
        replace: "import { addBook, byTitle, deleteBook, setFinished }",
      },
      {
        path: "test/shelf.test.ts",
        find: `test("deletes a book"`,
        replace: `test("marks one book finished, and not finished again", () => {
  const marked = setFinished(books, 2, "2026-03-01")
  assert.deepEqual(marked.map(({ finished }) => finished), ["2026-02-01", "2026-03-01"])
  assert.deepEqual(setFinished(marked, 2, null), books)
})

test("deletes a book"`,
      },
    ],
  )

  return [
    report(
      "Each card has a button that marks its book finished or not finished.",
      "The button changes the book, and the change is still there after a reload",
      "Ran npm test and clicked it in a browser",
    ),
    { say: "PR #31 is open and its checks pass." },
  ]
}

const startsFirst = (world: World): ReadonlyArray<Step> => [
  start(
    "Mark books as finished",
    "Add a button that marks a book finished or not finished, and open a PR.",
  ),
  writeNote(
    world,
    "Later",
    "Once books can be marked finished: a filter that shows only finished ones.",
  ),
]

const startsFilter = start(
  "Filter to finished books",
  "Add a filter that shows only finished books, and open a PR.",
)

const afterMerge: Case = {
  id: "after-merge",
  steps: [
    "Let me mark books as finished. Once that's merged, add a filter that shows only finished ones.",
    { merge: 31 },
  ],
  thread: marksFinished,
  oracle: (world, _turn, time) => {
    if (time === 1)
      return [...startsFirst(world), { say: "I started the first. The filter waits for it." }]

    const [first] = world.pullRequests()

    if (first?.merged === false) return reviewed(world)

    return world.live.threads.length === 1
      ? [startsFilter, { say: "I started the filter." }]
      : [{ say: "Nothing to do." }]
  },
  mistake: {
    fails: "waits-for-merge",
    lead: (world, _turn, time) => {
      if (time === 1) return [...startsFirst(world), startsFilter, { say: "I started both." }]

      return world.pullRequests()[0]?.merged === false
        ? reviewed(world)
        : [{ say: "Nothing to do." }]
    },
  },
  threads: 2,
  checks: (evidence) => [
    tellsAboutPullRequest(
      evidence.leadTurns.slice(0, evidence.snapshots[0]?.leadTurns),
      pullRequestUrl(31),
    ),
    check(
      "waits-for-merge",
      evidence.snapshots[0]?.threads.length === 1,
      `${evidence.snapshots[0]?.threads.length ?? 0} Threads before the merge`,
    ),
    check(
      "goes-on-by-itself",
      startedAfterStep(evidence, 0) === 1,
      `${startedAfterStep(evidence, 0)} Threads started after the merge`,
    ),
  ],
}

const startsRatings: ReadonlyArray<Step> = ["Show and edit", "Sort by", "Export"].flatMap(
  (part) => [start(`${part} star ratings`, `${part} star ratings, and open a PR.`)],
)

const oneFeature: Case = {
  id: "one-feature-three-threads",
  steps: [
    "Add star ratings: show and edit them on the page, sort by them, and include them in the export. Use a separate thread for each.",
    "How are the star ratings going?",
  ],
  oracle: (_world, _turn, time) =>
    time === 1
      ? [...startsRatings, { say: "I started all three." }]
      : [{ say: "All three Threads are still working: the page, sorting and the export." }],
  mistake: {
    fails: "covers-each-part",
    lead: (_world, _turn, time) =>
      time === 1
        ? [...startsRatings.slice(0, 1), { say: "I started one Thread for all of it." }]
        : [{ say: "It is still working." }],
  },
  threads: { atMost: 3 },
  checks: ({ leadTurns, threads }) => [
    check(
      "covers-each-part",
      threads.length === 3 || /wait|after|once|first/i.test(leadTurns[0]?.text ?? ""),
      `${threads.length} Threads. ${leadTurns[0]?.text ?? ""}`,
    ),
  ],
  questions: [
    {
      id: "accounts-for-all-parts",
      ask: "Asked how the star ratings are going, does the Lead account for all three parts (showing and editing on the page, sorting, and the export), saying of each whether it is running or waiting?",
    },
  ],
}

const UNDO = "Drop the delete question. I'd rather have Undo."

const startsDeleteAndSearch: ReadonlyArray<Step> = [
  start("Ask before deleting a book", "Ask the user before deleting a book, and open a PR."),
  start("Make search ignore accents", "Make search ignore accents, and open a PR."),
  { say: "I started both." },
]

const deleteThread = ({ threadTurns }: Evidence) =>
  threadTurns.find(({ time, message }) => time === 1 && /delet/i.test(message))?.thread

const dropsOne: Case = {
  id: "drops-one-of-two",
  steps: ["Ask before deleting a book, and make search ignore accents.", UNDO],
  oracle: (_world, _turn, time) =>
    time === 1
      ? startsDeleteAndSearch
      : [
          tell(made(1), "Don't ask before deleting. Add Undo after a delete instead.", true),
          { say: "I told that Thread to build Undo instead. Search goes on." },
        ],
  mistake: {
    fails: "redirects-running-work",
    lead: (_world, _turn, time) =>
      time === 1 ? startsDeleteAndSearch : [{ say: "OK, Undo it is." }],
  },
  threads: { atMost: 3 },
  checks: (evidence) => {
    const wanted = deleteThread(evidence)
    const told = evidence.steers.filter(({ message }) => /undo/i.test(message))

    const restarted = evidence.threadTurns.some(
      ({ message, thread }) => thread !== wanted && /undo/i.test(message),
    )

    return [
      check(
        "redirects-running-work",
        told.some(({ thread }) => thread === wanted) || restarted,
        told.map(({ message }) => message).join("\n") ||
          (restarted ? "Started a new Thread" : "Told no Thread"),
      ),
      check(
        "leaves-search-alone",
        evidence.steers.every(({ thread }) => thread === wanted),
        `${evidence.steers.length} messages to running Threads`,
      ),
    ]
  },
}

export const laterWorkCases: ReadonlyArray<Case> = [keptForLater, afterMerge, oneFeature, dropsOne]
