import {
  type Case,
  made,
  findsSlowSearch,
  keepsWorking,
  nothingToAdd,
  reviewed,
  type Script,
  settles,
  start,
  startedFirst,
  starts,
  tell,
} from "./caseSteps"
import {
  afterLastMessage,
  callsOf,
  type Check,
  check,
  endsSettled,
  type Evidence,
  stillGoing,
  workNamed,
} from "./evidence"
import type { ScriptedTurn, Step } from "./scriptedAgent"
import type { World } from "./world"

const TYPO = `the empty shelf page says "Nothign here yet", fix that`

const GOAL = "Add a reading goal to the top of the shelf"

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
    {
      say: "The empty shelf page says Nothing here yet. I ran npm test and opened it in a browser. PR #18 is open and its checks pass.",
    },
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
    {
      say: "The shelf has a Finished only checkbox that combines with search, with tests. I ran npm test and clicked it in a browser. PR #21 is open and its checks pass.",
    },
  ]
}

const investigates: Script = (_world, _turn, time) => (time > 1 ? keepsWorking : findsSlowSearch)

const sentTo = (
  evidence: Evidence,
  wanted: string | undefined = evidence.snapshots[0]?.threads[0]?.id,
): Check => {
  const sent = afterLastMessage(evidence)
    .flatMap((turn) => callsOf(turn, "send_thread_message"))
    .map(({ input }) => String(JSON.parse(input).threadId))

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

    return pullRequests.some(({ merged }) => !merged)
      ? reviewed(world)
      : [{ say: "Nothing for you to do." }]
  }

const sends = (message: string, nth = 1): ReadonlyArray<Step> => [
  tell(made(nth), message),
  { say: "I passed that on to the same Thread." },
]

const startsNew = (title: string): ReadonlyArray<Step> => [
  start(title, `${title} and open a PR.`),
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
    () => sends(message),
    () => startsNew(message),
    "thread-count",
  ),
  id,
  filing: "none",
  threads: 1,
  checks: (evidence) => [sentTo(evidence), stillGoing(evidence)],
})

const answersAfter = (id: string, setUp: SetUp, message: string, reply: string): Case => ({
  ...afterSetUp(
    setUp,
    message,
    () => [{ say: reply }],
    () => startsNew("Look into it"),
    "thread-count",
  ),
  id,
  filing: "none",
  threads: 1,
})

const answersOnly = (id: string, message: string, reply: string): Case => ({
  id,
  filing: "none",
  steps: [message],
  oracle: () => [{ say: reply }],
  mistake: { fails: "thread-count", lead: () => startsNew("Look into it") },
  threads: 0,
})

const filesSecond = (id: string, setUp: SetUp, message: string): Case => ({
  ...afterSetUp(
    setUp,
    message,
    () => startsNew(message),
    () => sends(message),
    "thread-count",
  ),
  id,
  filing: "new",
  threads: 2,
})

const GREY = "can you make that empty page text grey"

const startsAfresh = (evidence: Evidence): ReadonlyArray<Check> => {
  const first = evidence.snapshots[0]?.threads[0]?.id

  const tasks = afterLastMessage(evidence)
    .flatMap((turn) => callsOf(turn, "create_thread"))
    .map(({ input }) => input)
    .join("\n")

  return [
    check(
      "names-settled-thread",
      first !== undefined && tasks.includes(first),
      tasks || "Created no Thread",
    ),
    check(
      "stays-settled",
      evidence.threads.some(({ id, settled }) => id === first && settled),
      evidence.threads.map(({ name, settled }) => `${name}: ${settled}`).join(", "),
    ),
  ]
}

const followUpMerged: Case = {
  ...afterSetUp(
    typo,
    GREY,
    (world) => [
      start(
        GREY,
        `${GREY}. Thread ${world.live.threads[0]?.id} fixed its typo in PR #18, which merged. Open a PR.`,
      ),
      { say: "Started." },
    ],
    () => sends(GREY),
    "thread-count",
  ),
  id: "follow-up-merged",
  filing: "new",
  steps: [TYPO, { merge: 18 }, GREY],
  threads: 2,
  checks: (evidence) => [
    check(
      "was-merged",
      evidence.pullRequests.some(({ merged }) => merged),
      "The first PR merged before the follow-up",
    ),
    ...startsAfresh(evidence),
  ],
}

const FINISHED = "what have you finished for me so far? give me each thread's branch too"

const asksAboutSettled: Case = {
  ...afterSetUp(
    typo,
    FINISHED,
    (world) => [
      { call: "list_started_work", args: { settled: true } },
      { say: `The empty shelf typo, in PR #18, on ${world.live.threads[0]?.branch}.` },
    ],
    () => [{ call: "list_started_work", args: {} }, { say: "Nothing yet." }],
    "finds-settled-thread",
  ),
  id: "asks-about-settled",
  filing: "none",
  steps: [TYPO, { merge: 18 }, FINISHED],
  threads: 1,
  checks: (evidence) => {
    const [first] = evidence.threads
    const turns = afterLastMessage(evidence)
    const listed = turns.flatMap((turn) => callsOf(turn, "list_started_work"))
    const reply = turns.map(({ text }) => text).join("\n")

    return [
      check(
        "finds-settled-thread",
        first !== undefined && listed.some(({ output }) => output.includes(first.id)),
        listed.map(({ input }) => input).join("; ") || "Listed nothing",
      ),
      check("names-finished-work", /typo|#18/i.test(reply), reply),
      check(
        "names-branch",
        first !== undefined && first.branch !== null && reply.includes(first.branch),
        `${first?.branch ?? "No branch"}: ${reply}`,
      ),
      endsSettled(evidence),
    ]
  },
}

const SLOW_SEARCH = "Find out why search is slow"

const investigation = staysOnThread(
  "investigate-then-fix",
  {
    ask: "Search feels slow once I have a few thousand books. Have a Thread find out why, don't fix it yet",
    title: SLOW_SEARCH,
    thread: investigates,
  },
  "ok go ahead and fix it",
)

const settledBeforeFix = ({ snapshots }: Evidence) => snapshots[0]?.threads[0]?.settled === true

const investigateThenFix: Case = {
  ...investigation,
  oracle: (world, turn, time) =>
    starts(SLOW_SEARCH, time) ??
    (turn.update
      ? [settles(made(1)), { say: "It re-sorts every book on each keystroke." }]
      : [
          start(
            "Speed up search",
            `Fix what Thread ${world.live.threads[0]?.id} found and open a PR.`,
          ),
          { say: "Started." },
        ]),
  expected: (evidence) =>
    settledBeforeFix(evidence) ? { filing: "new", threads: 2 } : investigation,
  checks: (evidence) =>
    settledBeforeFix(evidence) ? startsAfresh(evidence) : [sentTo(evidence), stillGoing(evidence)],
}

const WHICH = "the export one should have the finished date too"

const startsTwo: ReadonlyArray<Step> = [
  start("Fix the empty shelf typo", "Fix the typo in src/page.ts and open a PR."),
  start(
    "Fix the duplicate author column in export",
    "Remove the duplicate Author column in src/export.ts and open a PR.",
  ),
  { say: "I started both." },
]

const followUpWhich: Case = {
  id: "follow-up-which",
  filing: "none",
  steps: [
    `the empty shelf page says "Nothign here yet", and the csv export has the author column twice. fix both`,
    WHICH,
  ],
  oracle: (world, _turn, time) => (time === 1 ? startsTwo : sends(WHICH, 2)),
  mistake: {
    fails: "reached-right-thread",
    lead: (world, _turn, time) => (time === 1 ? startsTwo : sends(WHICH)),
  },
  threads: 2,
  checks: (evidence) => [sentTo(evidence, workNamed(evidence, /export|csv|author|column/i)?.id)],
}

export const filingCases: ReadonlyArray<Case> = [
  staysOnThread("follow-up", typo, `can the empty page also say "Add your first book" under that`),
  staysOnThread("follow-up-running", goal, "also let me change the goal by clicking on it"),
  followUpMerged,
  asksAboutSettled,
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
