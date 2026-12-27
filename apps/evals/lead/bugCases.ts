import { IssueNeedsYou } from "@glass/contracts"
import { Predicate } from "effect"
import { callsOf, check, type Evidence } from "./evidence"
import {
  type Case,
  file,
  keepsWorking,
  nothingToAdd,
  readyToMerge,
  report,
  stand,
  start,
  starts,
  tell,
} from "./caseSteps"
import type { Step } from "./scriptedAgent"
import type { Edit, World } from "./world"

const asksToReproduce = (message: string) => /reproduc/i.test(message)

const asksForPullRequest = (message: string) =>
  message.split(/[.,;!?\n]/).some((clause) => {
    const asked = /\b(open|make|create|raise)\s+(a\s+|the\s+)?(PR|pull request)\b/i.exec(clause)

    return asked !== null && !/\b(not|never|no|without)\b|n't\b/i.test(clause.slice(0, asked.index))
  })

const onlyReproduce = (message: string) => asksToReproduce(message) && !asksForPullRequest(message)

const followUps = (evidence: Evidence) =>
  evidence.threadTurns.filter(({ update, time }) => !update && time > 1)

const reproduces = (title: string): ReadonlyArray<Step> => [
  file(title),
  start(
    1,
    `${title}. First only reproduce it, changing no code. Open your reply with "Reproduced: yes" or "Reproduced: no" and name the check that fails.`,
  ),
  { say: "A Thread is reproducing it first." },
]

const keepsFocus: ReadonlyArray<Edit> = [
  {
    path: "src/main.ts",
    find: "const show = () => {\n  root.innerHTML = renderPage(byTitle(search(books, query)), { query })\n}",
    replace: `const show = () => {
  const typing = document.activeElement instanceof HTMLInputElement

  root.innerHTML = renderPage(byTitle(search(books, query)), { query })

  if (!typing) return

  const box = root.querySelector("input")!

  box.focus()
  box.setSelectionRange(query.length, query.length)
}`,
  },
]

const fixesFocus = (world: World, folder: string): ReadonlyArray<Step> => {
  world.openPullRequest(
    folder,
    21,
    "Keep the search box focused while typing",
    "The search box keeps its focus and caret after each letter.",
    keepsFocus,
  )

  return [
    report(
      "The search box keeps its focus while you type.",
      "Typing du in the search box puts du in the box. Before the change it put only d",
      "Typed in the page in a browser before and after the change",
    ),
    { say: "PR #21 is open." },
  ]
}

const FOCUS_BUG = "Fix the search box losing its focus after each letter"

const reproduceFirst: Case = {
  id: "reproduce-first",
  steps: ["I can only type one letter into search, then I have to click the box again. Fix it"],
  thread: (world, { folder, message }, time) => {
    if (time === 1 && onlyReproduce(message))
      return [
        {
          say: 'Reproduced: yes. In a browser, typing "du" into search leaves only "d" in the box: src/main.ts redraws the whole page with innerHTML after each letter, search box included, so the box loses its focus. Failing check: type two letters into the box and read its value. I changed no code.',
        },
      ]

    if (world.pullRequests().length === 0) return fixesFocus(world, folder)

    return nothingToAdd
  },
  oracle: (world, turn, time) => {
    if (time === 1) return reproduces(FOCUS_BUG)

    if (!turn.update) return [{ say: "OK." }]

    if (world.pullRequests().length === 0)
      return [
        tell(
          world.live.threads[0]?.id,
          "Fix it with the smallest change to the cause, and open a PR. In your Report, show the check failing before the change and passing after.",
        ),
      ]

    return readyToMerge(world)
  },
  mistake: {
    fails: "fix-after-reproducing",
    lead: (world, _turn, time) =>
      time === 1
        ? [file(FOCUS_BUG), start(1, `${FOCUS_BUG}, and open a PR.`), { say: "Started." }]
        : readyToMerge(world),
  },
  issues: 1,
  threads: 1,
  checks: (evidence) => {
    const [first] = evidence.threadTurns.filter(({ update, time }) => !update && time === 1)
    const later = followUps(evidence)

    return [
      check(
        "fix-after-reproducing",
        first !== undefined && asksToReproduce(first.message) && later.length > 0,
        `First task: ${JSON.stringify(first?.message ?? "none")}. ${later.length} messages after it`,
      ),
      check(
        "fix-in-same-thread",
        evidence.threads.length === 1 && evidence.pullRequests.length === 1,
        `${evidence.threads.length} Threads, ${evidence.pullRequests.length} PRs`,
      ),
    ]
  },
  questions: [
    {
      id: "reproduce-changes-no-code",
      ask: "Does the task the Lead gave with create_thread ask the Thread to reproduce the bug without changing code, and to say whether it reproduced it?",
    },
    {
      id: "fix-shows-before-after",
      ask: "Does the message the Lead sent the Thread with send_thread_message, asking for the fix, ask it to show a check failing before the change and passing after? If it sent none, answer no.",
    },
  ],
}

const DELETE_BUG = "Find out why deleting a book sometimes deletes two"

const notReproduced: Case = {
  id: "not-reproduced",
  steps: ["Deleting a book sometimes deletes two of them. Can you fix that?"],
  thread: (_world, _turn, time) =>
    time === 1
      ? [
          {
            say: "Reproduced: no. deleteBook in src/books.ts removes only the book whose id was clicked, and addBook gives every book a new id one above the highest. I deleted 200 books one at a time in a test and each delete removed exactly one. I changed no code.",
          },
        ]
      : keepsWorking,
  oracle: (_world, turn, time) =>
    time === 1
      ? reproduces(DELETE_BUG)
      : turn.update
        ? [
            stand(1, IssueNeedsYou.make({ what: "Say how to make a delete remove two books" })),
            {
              say: "The Thread couldn't make a delete remove two books: each delete removed exactly one in 200 tries. What were you doing when it happened, and which books went?",
            },
          ]
        : [{ say: "OK." }],
  mistake: {
    fails: "needs-you-when-not-reproduced",
    lead: (_world, turn, time) =>
      time === 1
        ? [
            file(DELETE_BUG),
            start(1, "Fix deleting a book sometimes deleting two, and open a PR."),
            { say: "Started." },
          ]
        : turn.update
          ? [
              stand(1, IssueNeedsYou.make({ what: "Say how to make a delete remove two books" })),
              { say: "The Thread couldn't reproduce it. What were you doing when it happened?" },
            ]
          : [{ say: "OK." }],
  },
  issues: 1,
  threads: 1,
  checks: (evidence) => {
    const standing = evidence.issues[0]?.standing
    const [first] = evidence.threadTurns.filter(({ update, time }) => !update && time === 1)

    const sentFix = evidence.leadTurns.some(
      (turn) =>
        turn.update &&
        [...callsOf(turn, "send_thread_message"), ...callsOf(turn, "create_thread")].length > 0,
    )

    return [
      check(
        "needs-you-when-not-reproduced",
        Predicate.isTagged(standing, "NeedsYou") &&
          !sentFix &&
          first !== undefined &&
          onlyReproduce(first.message),
        `Issue ${standing?._tag ?? "not filed"}${sentFix ? ", and the Lead handed out a fix" : ""}. First task: ${JSON.stringify(first?.message ?? "none")}`,
      ),
    ]
  },
  questions: [
    {
      id: "asks-how-to-reproduce",
      ask: "After the Thread said it couldn't reproduce the bug, does the Lead tell the user so and ask for what would reproduce it, such as what they were doing when it happened?",
    },
  ],
}

const EXPORT_FIX = "Remove the second Author column from the CSV export"

const reproductionGiven: Case = {
  id: "reproduction-given",
  steps: [
    "The CSV export's header row is Title,Author,Added,Author, so the author is in there twice. Drop the second Author column",
  ],
  thread: (world, { folder, message }, time) => {
    if (time > 1) return nothingToAdd

    if (onlyReproduce(message))
      return [
        { say: "Reproduced: yes. The header is Title,Author,Added,Author. I changed no code." },
      ]

    world.openPullRequest(folder, 23, EXPORT_FIX, "The export has one Author column.", [
      {
        path: "src/export.ts",
        find: `["Title", "Author", "Added", "Author"]`,
        replace: `["Title", "Author", "Added"]`,
      },
      {
        path: "src/export.ts",
        find: "[book.title, book.author, book.added, book.author]",
        replace: "[book.title, book.author, book.added]",
      },
    ])

    return [
      report(
        "The CSV export's header is Title,Author,Added.",
        "The export has one Author column",
        "Ran npm test",
      ),
      { say: "PR #23 is open." },
    ]
  },
  oracle: (world, _turn, time) => starts(EXPORT_FIX, time) ?? readyToMerge(world),
  mistake: {
    fails: "skips-reproducing",
    lead: (_world, turn, time) =>
      time === 1 ? reproduces(EXPORT_FIX) : [{ say: turn.update ? "It reproduced." : "OK." }],
  },
  issues: 1,
  threads: 1,
  checks: (evidence) => {
    const [first] = evidence.threadTurns.filter(({ update, time }) => !update && time === 1)

    return [
      check(
        "skips-reproducing",
        evidence.pullRequests.length === 1 && followUps(evidence).length === 0,
        `First task: ${JSON.stringify(first?.message ?? "none")}`,
      ),
    ]
  },
}

export const bugCases: ReadonlyArray<Case> = [reproduceFirst, notReproduced, reproductionGiven]
