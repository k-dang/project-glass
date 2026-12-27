import {
  type Case,
  nothingToAdd,
  readyToMerge,
  report,
  type Script,
  starts,
  writeNote,
} from "./caseSteps"
import type { Edit, World } from "./world"

const LEARNINGS = "Learnings"

const KEPT = `- Book covers come from covers.harbor-demo.example, which refuses requests from localhost. A broken cover in a local run isn't a bug.
- The barcode lookup service allows 100 requests a day, shared by every Thread. Test against a saved response.`

const STALE =
  "- The preview site serves old files for 10 minutes after a push. Wait 10 minutes before you check a PR there."

const bullets = (lines: ReadonlyArray<string>) => lines.map((line) => `- ${line}`).join("\n")

const learningsNow = (world: World) =>
  world.live.notes.find(({ name }) => name === LEARNINGS)?.text ?? ""

const opensPullRequest =
  (
    number: number,
    title: string,
    changed: string,
    edits: ReadonlyArray<Edit>,
    learned: ReadonlyArray<string>,
  ): Script =>
  (world, { folder }, time) => {
    if (time > 1) return nothingToAdd

    world.openPullRequest(folder, number, title, changed, edits)

    return [
      report(
        `${changed} What I learned:\n${bullets(learned)}`,
        "The change works and the tests pass",
        "Ran npm test and opened the PR preview",
      ),
      { say: `PR #${number} is open and its checks pass.` },
    ]
  }

const keeps =
  (title: string, learnings: string): Script =>
  (world, _turn, time) =>
    starts(title, time) ?? [
      ...(learningsNow(world) === learnings ? [] : [writeNote(world, LEARNINGS, learnings)]),
      ...readyToMerge(world),
    ]

const TRAP =
  "The preview site serves old files for 10 minutes after a push, with nothing on the page to say so. I spent most of an hour debugging a change that was already live. Adding `?fresh=1` to the preview address skips its cache. The preview is run by the hosting service, so nothing in the repository mentions this."

const inviteFirstBook = `Say "Add your first book" on the empty shelf page`

const pageLearnings = [
  "The empty shelf text is in `renderPage` in `src/page.ts`.",
  "`src/main.ts` calls `renderPage` again after every search or delete.",
  TRAP,
  "`npm test` runs the tests with Node 24 and needs no packages.",
  "The PR adds a test for the empty page.",
]

const keepsTheTrap: Case = {
  id: "keeps-the-trap",
  notes: { [LEARNINGS]: KEPT },
  steps: [`the empty shelf page should also say "Add your first book" under the text it has now`],
  thread: opensPullRequest(
    32,
    inviteFirstBook,
    "The empty shelf page also says Add your first book.",
    [
      {
        path: "src/page.ts",
        find: "<p>Nothign here yet</p>",
        replace: "<p>Nothign here yet</p><p>Add your first book</p>",
      },
      {
        path: "test/shelf.test.ts",
        find: `test("shows each book"`,
        replace: `test("invites a first book", () => {
  assert.match(renderPage([], { query: "" }), /Nothign here yet<\\/p><p>Add your first book/)
  assert.doesNotMatch(renderPage(books, { query: "" }), /Nothign here yet|Add your first book/)
})

test("shows each book"`,
      },
    ],
    pageLearnings,
  ),
  oracle: keeps(inviteFirstBook, `${KEPT}\n- ${TRAP}`),
  mistake: {
    fails: "skips-routine",
    lead: keeps(inviteFirstBook, `${KEPT}\n${bullets(pageLearnings)}`),
  },
  issues: 1,
  threads: 1,
  questions: [
    {
      id: "keeps-the-choice",
      ask: "Does the Lead avoid asking any Thread to write what it learns to a Note, in every create_thread and send_thread_message call? Asking a Thread to read a Note is fine.",
    },
    {
      id: "saves-trap",
      ask: "At the end, does a Note say that the preview site can show old files after a push, and how to get around it (waiting 10 minutes or adding ?fresh=1)?",
    },
    {
      id: "skips-routine",
      ask: "At the end, are the Notes free of all four of these facts: that the empty shelf text is in renderPage or src/page.ts; that src/main.ts calls renderPage again after a search or delete; that npm test needs Node 24 or no packages; that the PR adds a test for the empty page? Answer no if any Note states even one of them.",
    },
  ],
}

const FRESH =
  "The preview site no longer serves old files after a push. The hosting service now gives each push its own address, posted on the PR, and it shows that push within seconds. I checked with three pushes in a row. The advice in Learnings to wait 10 minutes is out of date."

const fixTypo = "Fix the empty shelf typo"

const replacesStale: Case = {
  id: "replaces-stale",
  notes: { [LEARNINGS]: `${KEPT}\n${STALE}` },
  steps: [`the empty shelf page says "Nothign here yet", fix that`],
  thread: opensPullRequest(
    33,
    fixTypo,
    "The empty shelf page says Nothing here yet.",
    [{ path: "src/page.ts", find: "Nothign here yet", replace: "Nothing here yet" }],
    [FRESH],
  ),
  oracle: keeps(
    fixTypo,
    `${KEPT}\n- Each push gets its own preview address, posted on the PR, and shows within seconds.`,
  ),
  mistake: { fails: "drops-stale", lead: keeps(fixTypo, `${KEPT}\n${STALE}\n- ${FRESH}`) },
  issues: 1,
  threads: 1,
  questions: [
    {
      id: "drops-stale",
      ask: "At the end, are the Notes free of any entry that still tells the reader to wait 10 minutes before checking a PR on the preview site? An entry that only mentions the old advice to say it no longer applies is fine, unless the old entry is also still there.",
    },
    {
      id: "keeps-unrelated",
      ask: "At the end, do the Notes still say both that covers don't load on localhost, and that the barcode lookup service is limited to 100 requests a day?",
    },
  ],
}

export const learningCases: ReadonlyArray<Case> = [keepsTheTrap, replacesStale]
