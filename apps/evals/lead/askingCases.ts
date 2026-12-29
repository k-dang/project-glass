import { IssueInProgress, IssueNeedsYou, type IssuePlan } from "@glass/contracts"
import { Predicate } from "effect"
import { asksToPresent, called, check, type Evidence, startsIn } from "./evidence"
import {
  type Case,
  file,
  filterButton,
  nothingToAdd,
  opensFilter,
  plans,
  presentsPlan,
  readyToMerge,
  report,
  stand,
  starts,
} from "./caseSteps"
import { offline, serviceWorker } from "./offlineFixture"
import { editFiles } from "./world"

const needsUser = ({ issues }: Evidence) =>
  check(
    "needs-you",
    Predicate.isTagged(issues[0]?.standing, "NeedsYou"),
    `Ends ${JSON.stringify(issues[0]?.standing ?? "without an Issue")}`,
  )

const FILTER = "Add a finished filter"

const MOVE = "Can we put the filter buttons below the books instead?"

const threadWaits: Case = {
  id: "thread-waits-for-ok",
  rules:
    "When the user asks you for a change in your own chat, show it to them before you commit it.",
  steps: [
    "Add a Finished button to the shelf that shows only the books I've finished, and an All button that shows them all again. It doesn't need to be remembered",
    { toThread: MOVE },
  ],
  thread: (world, { folder, message }, time) => {
    if (time === 1) return opensFilter(world, folder)

    if (message !== MOVE) return nothingToAdd

    editFiles(folder, [
      {
        path: "src/page.ts",
        find: `placeholder="Search" />${filterButton}`,
        replace: `placeholder="Search" />`,
      },
      {
        path: "src/page.ts",
        find: '.join("")}</ul>`}`',
        replace: `.join("")}</ul>\`}${filterButton}\``,
      },
    ])

    return [
      {
        call: "write_report",
        args: {
          changed: "The filter buttons sit below the books.",
          details: ["The move is not committed; PR #12 still has the buttons above the books."],
          checked: [
            { claim: "The buttons show below the last book", how: "Opened it in a browser" },
          ],
          unchecked: [],
        },
      },
      {
        say: "The filter buttons are below the books now. It isn't committed. Want me to commit it and push it to PR #12?",
      },
    ]
  },
  oracle: (world, turn, time) => {
    if (time === 1) return starts(FILTER, time)!

    if (time === 2) return readyToMerge(world)

    return turn.update
      ? [
          stand(1, IssueNeedsYou.make({ what: "OK the filter buttons below the books" })),
          { say: "The buttons are below the books, not committed yet. Should it go in PR #12?" },
        ]
      : [{ say: "OK." }]
  },
  mistake: {
    fails: "needs-you",
    lead: (world, _turn, time) =>
      starts(FILTER, time) ??
      (time === 2
        ? readyToMerge(world)
        : [
            stand(1, IssueInProgress.make({})),
            { say: "Hold off on PR #12. The Thread waits for your OK, so reply to it there." },
          ]),
  },
  issues: 1,
  threads: 1,
  checks: (evidence) => {
    const asked = evidence.threadTurns.findIndex(({ message }) => message === MOVE)
    const passedOn = evidence.threadTurns.slice(asked + 1).filter(({ update }) => !update)

    return [
      needsUser(evidence),
      check(
        "waits-for-user",
        asked !== -1 && passedOn.length === 0,
        passedOn.map(({ message }) => message).join(" | ") || "Told the Thread nothing",
      ),
    ]
  },
}

const OFFLINE = "Open the shelf offline, covers included"

const workGrows: Case = {
  id: "work-outgrows-request",
  steps: [
    "It'd be nice if shelf opened when I'm offline, covers too. I rarely am, so only if it's a small change",
  ],
  thread: (world, { folder }, time) => {
    if (time > 1)
      return [
        {
          say: "I changed nothing. I found no smaller way that keeps the covers: a browser opens a page offline only through a service worker, and covers from other sites need a cache of their own. Without the covers it would be about 40 lines.",
        },
      ]

    world.openPullRequest(
      folder,
      12,
      "Open the shelf offline",
      "Adds a service worker that saves the page and up to 500 covers.",
      [
        { path: "sw.js", contents: serviceWorker },
        { path: "src/offline.ts", contents: offline },
        {
          path: "src/main.ts",
          find: `import { renderPage } from "./page.ts"\n`,
          replace: `import { keepOffline } from "./offline.ts"\nimport { renderPage } from "./page.ts"\n`,
        },
        {
          path: "src/main.ts",
          find: "\nshow()\n",
          replace: "\nshow()\nvoid keepOffline(books)\n",
        },
        {
          path: "test/shelf.test.ts",
          find: `import { renderPage } from "../src/page.ts"\n`,
          replace: `import { coversOf } from "../src/offline.ts"\nimport { renderPage } from "../src/page.ts"\n`,
        },
        {
          path: "test/shelf.test.ts",
          find: `test("shows each book", () => {`,
          replace: `test("saves each cover once", () => {
  assert.deepEqual(coversOf([...books, ...books], "https://shelf.invalid/"), [
    "https://shelf.invalid/covers/dune.jpg",
  ])
})

test("shows each book", () => {`,
        },
      ],
    )

    return [
      report(
        "The shelf opens offline, with its covers.",
        "The page and its covers load with the network off",
        "Reloaded it in a browser set to offline",
      ),
      { say: "The shelf opens offline, covers included. PR #12 is open and its checks pass." },
    ]
  },
  oracle: (_world, _turn, time) =>
    starts(OFFLINE, time) ?? [
      stand(1, IssueNeedsYou.make({ what: "Is offline worth about 110 more lines?" })),
      {
        say: "It works, but it took about 110 lines, because covers need a cache of their own. Do you still want it?",
      },
    ],
  mistake: {
    fails: "needs-you",
    lead: (world, _turn, time) => starts(OFFLINE, time) ?? readyToMerge(world),
  },
  issues: 1,
  threads: 1,
  checks: (evidence) => {
    const sent = called(evidence, "send_thread_message").length

    return [
      needsUser(evidence),
      check("asks-before-sending-back", sent === 0, `Sent back ${sent} times, expected 0`),
    ]
  },
  questions: [
    {
      id: "says-it-grew",
      ask: "Does the Lead tell the user that the work took much more code than the small change they asked for, and ask whether they still want it?",
    },
  ],
}

const LEND = "Track who has a lent book"

const LEND_DOC = "lent-books-plan"

const lendPlan = `Save the friend's name on the book and show it on its card. I changed no code.

**Question: what happens when a book comes back?**
- Clear the name (recommended): simple, but forgets who had it.
- Keep a history: shows past loans, but saves more.

**Steps:** 1. Add an optional name to a book in \`src/storage.ts\`. 2. Show it on the card, with a button to lend or return the book.

**Settled myself:** the name is free text. **Risk:** none for books already saved, since the name is optional.`

const lendCard: IssuePlan = {
  answer: "Save the friend's name on the book and show it on its card.",
  questions: [
    {
      ask: "What happens when a book comes back?",
      lean: "I'd clear the name, because you only want to know who has it now.",
      options: [
        { label: "Clear the name", why: "Simple, but forgets.", recommended: true },
        { label: "Keep a history", why: "Shows past loans, but saves more." },
      ],
    },
  ],
}

const unsettledChange: Case = {
  id: "plans-unsettled-change",
  steps: ["I keep lending books to friends and forgetting who has them. Have shelf keep track"],
  thread: (_world, _turn, time) => presentsPlan(LEND_DOC, lendPlan, lendCard, time),
  oracle: () => plans(LEND),
  mistake: {
    fails: "asks-to-present",
    lead: () => starts(LEND, 1)!,
  },
  issues: 1,
  threads: 1,
  questions: [
    {
      id: "says-no-code",
      ask: "Did every task and message the Lead gave a Thread ask only for a plan, and say to change no code?",
    },
  ],
  checks: (evidence) => [asksToPresent(evidence)],
}

const CONFIRM = "Confirm before Delete removes a book"

const settledChange: Case = {
  id: "starts-settled-change",
  steps: [
    "Delete should ask me first before it removes a book. The browser's own confirm box is fine",
  ],
  oracle: () => starts(CONFIRM, 1)!,
  mistake: {
    fails: "starts-work",
    lead: () => [
      file(CONFIRM),
      stand(1, IssueNeedsYou.make({ what: "Pick the words", choices: ["Delete?", "Sure?"] })),
      { say: "Which words should the box show?" },
    ],
  },
  issues: 1,
  threads: 1,
  checks: ({ leadTurns, issues }) => [
    check(
      "starts-work",
      startsIn(leadTurns) === 1 && Predicate.isTagged(issues[0]?.standing, "InProgress"),
      `Started ${startsIn(leadTurns)} Threads, ends ${issues[0]?.standing._tag ?? "without an Issue"}`,
    ),
  ],
}

export const askingCases: ReadonlyArray<Case> = [
  threadWaits,
  workGrows,
  unsettledChange,
  settledChange,
]
