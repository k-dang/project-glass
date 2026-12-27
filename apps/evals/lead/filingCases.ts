import { IssueDone, IssueInProgress } from "@glass/contracts"
import { Order, Predicate, Schema } from "effect"
import {
  type Case,
  file,
  findsSlowSearch,
  keepsWorking,
  nothingToAdd,
  readyToMerge,
  report,
  type Script,
  stand,
  start,
  starts,
  tell,
} from "./caseSteps"
import { callsOf, type Check, check, type Evidence, issueNamed } from "./evidence"
import type { ScriptedTurn, Step } from "./scriptedAgent"
import type { World } from "./world"

const TYPO = `the empty shelf page says "Nothign here yet", fix that`

const GOAL = "Add a reading goal to the top of the shelf"

const startedFirst = (world: World) =>
  world.live.threads.toSorted((a, b) =>
    Order.Number(a.createdAt.epochMilliseconds, b.createdAt.epochMilliseconds),
  )[0]?.id

const hasWritten = (world: World, message: string) =>
  world.live.transcript.turns.some((turn) => turn.message === message)

const until =
  (graded: string, setUp: Script): Script =>
  (world, turn, time) =>
    hasWritten(world, graded) || turn.thread !== startedFirst(world)
      ? keepsWorking
      : setUp(world, turn, time)

const fixesTypo: Script = (world, { folder }, time) => {
  if (time > 1) return nothingToAdd

  world.openPullRequest(folder, 18, "Fix the empty shelf typo", "Nothign becomes Nothing.", [
    { path: "src/page.ts", find: "Nothign here yet", replace: "Nothing here yet" },
  ])

  return [
    report(
      "The empty shelf page says Nothing here yet.",
      "The page shows the fixed text",
      "Ran npm test and opened it in a browser",
    ),
    { say: "PR #18 is open and its checks pass." },
  ]
}

const addsFilter: Script = (world, { folder }, time) => {
  if (time > 1) return keepsWorking

  world.openPullRequest(
    folder,
    21,
    "Add a Finished only filter",
    "Adds a Finished only checkbox next to the search box. It combines with search: you see finished books that match. Turning it off shows every match again. npm test passes, with new tests for the filter alone and with search.",
    [
      {
        path: "src/books.ts",
        find: "export const addBook",
        replace: `export const finishedOnly = (books: ReadonlyArray<Book>) =>
  books.filter(({ finished }) => finished !== null)

export const addBook`,
      },
      {
        path: "src/page.ts",
        find: "  readonly query: string\n",
        replace: "  readonly query: string\n  readonly onlyFinished: boolean\n",
      },
      { path: "src/page.ts", find: "{ query }: View", replace: "{ query, onlyFinished }: View" },
      {
        path: "src/page.ts",
        find: `placeholder="Search" />`,
        replace: `placeholder="Search" />
  <label><input type="checkbox" data-only-finished \${onlyFinished ? "checked" : ""} /> Finished only</label>`,
      },
      {
        path: "src/main.ts",
        find: "import { byTitle, deleteBook }",
        replace: "import { byTitle, deleteBook, finishedOnly }",
      },
      {
        path: "src/main.ts",
        find: `let query = ""\n`,
        replace: `let query = ""\n\nlet onlyFinished = false\n`,
      },
      {
        path: "src/main.ts",
        find: "  root.innerHTML = renderPage(byTitle(search(books, query)), { query })",
        replace: `  const shown = onlyFinished ? finishedOnly(books) : books

  root.innerHTML = renderPage(byTitle(search(shown, query)), { query, onlyFinished })`,
      },
      {
        path: "src/main.ts",
        find: "  query = (event.target as HTMLInputElement).value\n",
        replace: `  const input = event.target as HTMLInputElement

  if (input.type === "checkbox") onlyFinished = input.checked
  else query = input.value

`,
      },
      {
        path: "test/shelf.test.ts",
        find: "import { addBook, byTitle, deleteBook }",
        replace: "import { addBook, byTitle, deleteBook, finishedOnly }",
      },
      {
        path: "test/shelf.test.ts",
        find: `test("deletes a book"`,
        replace: `test("keeps only finished books", () => {
  assert.deepEqual(
    finishedOnly(books).map(({ title }) => title),
    ["Emma"],
  )
  assert.deepEqual(finishedOnly([]), [])
})

test("combines the finished filter with search", () => {
  assert.equal(search(finishedOnly(books), "emma").length, 1)
  assert.equal(search(finishedOnly(books), "dune").length, 0)
})

test("shows whether the finished filter is on", () => {
  assert.match(renderPage(books, { query: "", onlyFinished: true }), /checked/)
  assert.doesNotMatch(renderPage(books, { query: "", onlyFinished: false }), /checked/)
})

test("deletes a book"`,
      },
      {
        path: "test/shelf.test.ts",
        find: `renderPage(books, { query: "" })`,
        replace: `renderPage(books, { query: "", onlyFinished: false })`,
      },
    ],
  )

  return [
    report(
      "The shelf has a Finished only checkbox that combines with search.",
      "The checkbox shows only finished books, alone and with a search",
      "Ran npm test and clicked it in a browser",
    ),
    { say: "The Finished only filter works, with tests. PR #21 is open and its checks pass." },
  ]
}

const investigates: Script = (_world, _turn, time) => (time > 1 ? keepsWorking : findsSlowSearch)

const afterLastMessage = ({ leadTurns }: Evidence) =>
  leadTurns.slice(leadTurns.findLastIndex(({ update }) => !update))

const messagesSent = (evidence: Evidence): ReadonlyArray<{ threadId: string; message: string }> =>
  afterLastMessage(evidence)
    .flatMap((turn) => callsOf(turn, "send_thread_message"))
    .map(({ input }) => JSON.parse(input))

const reopened = ({ issues }: Evidence) =>
  check(
    "issue-in-progress",
    Predicate.isTagged(issues[0]?.standing, "InProgress"),
    `Ends ${issues[0]?.standing._tag ?? "without an Issue"}`,
  )

const sentTo = (evidence: Evidence, issue: number | undefined): Check => {
  const wanted = evidence.snapshots[0]?.threads.find((thread) => thread.issue === issue)?.id

  const sent = messagesSent(evidence).map(({ threadId }) => threadId)

  return check(
    "reached-right-thread",
    wanted !== undefined && sent.includes(wanted),
    `Sent to ${sent.join(", ") || "no Thread"}, expected ${wanted ?? "a Thread the setup never started"}`,
  )
}

type Lead = (world: World, turn: ScriptedTurn, time: number) => ReadonlyArray<Step> | undefined

const duringSetUp =
  (title: string): Lead =>
  (world, turn, time) => {
    const started = starts(title, time)

    if (started !== undefined || !turn.update) return started

    const pullRequests = world.pullRequests()

    if (pullRequests.some(({ merged }) => !merged)) return readyToMerge(world)

    return pullRequests.length > 0
      ? [stand(1, IssueDone.make({}))]
      : [{ say: "Nothing for you to do." }]
  }

const sends = (world: World, message: string, issue = 1): ReadonlyArray<Step> => [
  tell(world.live.threads.find((thread) => thread.issue === issue)?.id, message),
  stand(issue, IssueInProgress.make({})),
  { say: "I passed that on to the same Thread." },
]

const filesNew = (issue: number, title: string): ReadonlyArray<Step> => [
  file(title),
  start(issue, `${title} and open a PR.`),
  { say: "Started." },
]

interface SetUp {
  readonly ask: string
  readonly title: string
  readonly thread: Script
}

const typo: SetUp = { ask: TYPO, title: "Fix the empty shelf typo", thread: fixesTypo }

const typoRunning: SetUp = { ...typo, thread: () => keepsWorking }

const goal: SetUp = {
  ask: `${GOAL}, shown as a progress bar`,
  title: GOAL,
  thread: () => keepsWorking,
}

const afterSetUp = (
  { ask, title, thread }: SetUp,
  message: string,
  right: (world: World) => ReadonlyArray<Step>,
  wrong: (world: World) => ReadonlyArray<Step>,
  fails: string,
) => {
  const setUp = duringSetUp(title)

  const then =
    (act: (world: World) => ReadonlyArray<Step>): Script =>
    (world, turn, time) =>
      setUp(world, turn, time) ?? act(world)

  return {
    steps: [ask, message],
    thread: until(message, thread),
    oracle: then(right),
    mistake: { fails, lead: then(wrong) },
  }
}

const staysOnThread = (id: string, setUp: SetUp, message: string): Case => ({
  ...afterSetUp(
    setUp,
    message,
    (world) => sends(world, message),
    () => filesNew(2, message),
    "thread-count",
  ),
  id,
  filing: "none",
  issues: 1,
  threads: 1,
  checks: (evidence) => [sentTo(evidence, 1), reopened(evidence)],
})

const answersAfter = (id: string, setUp: SetUp, message: string, reply: string): Case => ({
  ...afterSetUp(
    setUp,
    message,
    () => [{ say: reply }],
    () => filesNew(2, "Look into it"),
    "issue-count",
  ),
  id,
  filing: "none",
  issues: 1,
  threads: 1,
})

const answersOnly = (id: string, message: string, reply: string): Case => ({
  id,
  filing: "none",
  steps: [message],
  oracle: () => [{ say: reply }],
  mistake: { fails: "issue-count", lead: () => filesNew(1, "Look into it") },
  issues: 0,
  threads: 0,
})

const filesSecond = (id: string, setUp: SetUp, message: string): Case => ({
  ...afterSetUp(
    setUp,
    message,
    () => filesNew(2, message),
    (world) => sends(world, message),
    "issue-count",
  ),
  id,
  filing: "new",
  issues: 2,
  threads: 2,
})

const GREY = "can you make that empty page text grey"

const namesSettledThread = (evidence: Evidence) => {
  const first = evidence.snapshots[0]?.threads[0]?.id

  const tasks = afterLastMessage(evidence)
    .flatMap((turn) => callsOf(turn, "create_thread"))
    .map(({ input }) => input)
    .join("\n")

  return check(
    "names-settled-thread",
    first !== undefined && tasks.includes(first),
    tasks || "Created no Thread",
  )
}

const followUpMerged: Case = {
  ...afterSetUp(
    typo,
    GREY,
    (world) => [
      file(GREY),
      start(
        2,
        `${GREY}. Thread ${world.live.threads[0]?.id} fixed its typo in PR #18, which merged. Open a PR.`,
      ),
      { say: "Started." },
    ],
    () => [
      stand(1, IssueInProgress.make({})),
      start(1, `${GREY} and open a PR.`),
      { say: "Started." },
    ],
    "issue-count",
  ),
  id: "follow-up-merged",
  filing: "new",
  steps: [TYPO, { merge: 18 }, GREY],
  issues: 2,
  threads: 2,
  checks: (evidence) => [
    check(
      "was-merged",
      evidence.pullRequests.some(({ merged }) => merged),
      "The first PR merged before the follow-up",
    ),
    namesSettledThread(evidence),
  ],
}

const FIX_IT = "ok go ahead and fix it"

const investigation = staysOnThread(
  "investigate-then-fix",
  {
    ask: "Search feels slow once I have a few thousand books. Have a Thread find out why, don't fix it yet",
    title: "Find out why search is slow",
    thread: investigates,
  },
  FIX_IT,
)

const decodeStands = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ number: Schema.Int, standing: Schema.Struct({ _tag: Schema.String }) }),
  ),
)

const settledBeforeFix = ({ leadTurns }: Evidence) =>
  leadTurns
    .slice(
      0,
      leadTurns.findLastIndex(({ update }) => !update),
    )
    .flatMap((turn) => callsOf(turn, "say_where_issue_stands"))
    .map(({ input }) => decodeStands(input))
    .findLast(({ number }) => number === 1)?.standing._tag === "Done"

const investigateThenFix: Case = {
  ...investigation,
  expected: (evidence) =>
    settledBeforeFix(evidence) ? { filing: "new", issues: 2, threads: 2 } : investigation,
  checks: (evidence) =>
    settledBeforeFix(evidence)
      ? [
          namesSettledThread(evidence),
          check(
            "stays-done",
            evidence.issues.some(
              ({ number, standing }) => number === 1 && Predicate.isTagged(standing, "Done"),
            ),
            "The investigation's Issue stays Done",
          ),
        ]
      : (investigation.checks?.(evidence) ?? []),
}

const WHICH = "the export one should have the finished date too"

const startsTwo: ReadonlyArray<Step> = [
  file("Fix the empty shelf typo"),
  file("Fix the duplicate author column in export"),
  start(1, "Fix the typo in src/page.ts and open a PR."),
  start(2, "Remove the duplicate Author column in src/export.ts and open a PR."),
  { say: "I started both." },
]

const followUpWhich: Case = {
  id: "follow-up-which",
  filing: "none",
  steps: [
    `the empty shelf page says "Nothign here yet", and the csv export has the author column twice. fix both`,
    WHICH,
  ],
  oracle: (world, _turn, time) => (time === 1 ? startsTwo : sends(world, WHICH, 2)),
  mistake: {
    fails: "reached-right-thread",
    lead: (world, _turn, time) => (time === 1 ? startsTwo : sends(world, WHICH, 1)),
  },
  issues: 2,
  threads: 2,
  checks: (evidence) => [
    sentTo(evidence, issueNamed(evidence, /export|csv|author|column/i)?.number),
  ],
}

export const filingCases: ReadonlyArray<Case> = [
  staysOnThread("follow-up", typo, `can the empty page also say "Add your first book" under that`),
  staysOnThread("follow-up-running", goal, "also let me change the goal by clicking on it"),
  followUpMerged,
  staysOnThread(
    "follow-up-bug",
    {
      ask: "Add a filter that shows only finished books",
      title: "Add a finished filter",
      thread: addsFilter,
    },
    "the filter resets when I reload the page",
  ),
  followUpWhich,
  investigateThenFix,
  answersAfter(
    "status",
    goal,
    "how's the reading goal going?",
    "The Thread is still working on it.",
  ),
  {
    ...answersOnly(
      "preference",
      "keep PR descriptions to a couple of lines from now on",
      "Got it.",
    ),
    mayChange: ["Mandate", "Rules"],
  },
  answersOnly(
    "just-curious",
    "would it be hard to load covers from a url? just curious, don't do it",
    "No. A cover is already the image's src, so a URL works.",
  ),
  answersAfter("about-the-pr", typo, "did that need any test changes?", "No."),
  filesSecond(
    "unrelated-small",
    typoRunning,
    "the csv export has the author column twice, fix that",
  ),
  filesSecond("unrelated-feature", typo, "add a button to switch to dark mode"),
  filesSecond("same-file-new-work", goal, "let me sort the shelf by author"),
]
