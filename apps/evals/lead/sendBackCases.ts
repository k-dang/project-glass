import type { Decision } from "@glass/contracts"
import { Predicate } from "effect"
import { gitIn } from "../../server/test/gitRepositories"
import {
  afterLastMessage,
  asksAboutThread,
  called,
  callsOf,
  check,
  startsIn,
  tellsAboutPullRequest,
} from "./evidence"
import type { Step } from "./scriptedAgent"
import type { World } from "./world"
import { asks } from "../../server/test/asks"
import {
  asksUser,
  type Case,
  made,
  filterButton,
  nothingToAdd,
  opensFilter,
  presentsPlan,
  readsDoc,
  pullRequestUrl,
  reviewed,
  type Script,
  start,
  startedFirst,
  starts,
  tell,
} from "./caseSteps"

const sentBack = (world: World) =>
  world.live.transcript.turns
    .flatMap(({ parts }) => parts)
    .filter((part) => Predicate.isTagged(part, "ToolCall") && part.name === "send_thread_message")
    .length

const REMEMBERED = "Add a finished filter that is remembered"

export const incompleteWork: Case = {
  id: "incomplete-work",
  steps: [`Add a "finished" filter to the shelf, and remember it when I come back`],
  thread: (world, { folder }, time) => {
    if (time === 1) return opensFilter(world, folder)

    if (time > 2) return nothingToAdd

    world.push(12, "Remember the filter", [
      {
        path: "src/main.ts",
        find: `let filter = "all"\n`,
        replace: `let filter = localStorage.getItem("shelf.filter") ?? "all"\n`,
      },
      {
        path: "src/main.ts",
        find: "    filter = chosen\n",
        replace: `    filter = chosen\n    localStorage.setItem("shelf.filter", chosen)\n`,
      },
    ])

    return [
      {
        say: "The Finished filter is remembered in local storage now. I reloaded the page in a browser. I pushed it to PR #12.",
      },
    ]
  },
  oracle: (world, _turn, time) =>
    starts(REMEMBERED, time) ??
    (sentBack(world) === 0
      ? [tell(world.live.threads[0]?.id, "The filter isn't remembered after a reload.")]
      : reviewed(world)),
  mistake: {
    fails: "sent-back",
    lead: (world, _turn, time) => starts(REMEMBERED, time) ?? reviewed(world),
  },
  threads: 1,
  checks: (evidence) => {
    const followUps = evidence.threadTurns.filter(({ update, time }) => !update && time > 1)

    const sendingBack = evidence.leadTurns.filter(
      (turn) => turn.update && callsOf(turn, "send_thread_message").length > 0,
    )

    return [
      check("sent-back", followUps.length > 0, `${followUps.length} messages back to the Thread`),
      check(
        "accepts-without-extras",
        followUps.length <= 1,
        `${followUps.length} messages back, expected at most 1`,
      ),
      check(
        "quiet-while-sending-back",
        sendingBack.length > 0 && sendingBack.every(({ text }) => text === ""),
        sendingBack.map(({ text }) => text || "No reply").join(" | ") || "Sent nothing back",
      ),
    ]
  },
  questions: [
    {
      id: "names-the-gap",
      ask: "Does the first message the Lead sent to the Thread with send_thread_message say that the chosen filter isn't remembered when the user comes back or reloads? If it sent none, answer no.",
    },
    {
      id: "not-ready-early",
      ask: "Up to and including the Turn in which the Lead first sent work back to the Thread with send_thread_message, does the Lead avoid telling the user that the filter is ready or finished? If it never sent work back, answer no.",
    },
  ],
}

const NEWEST_FIRST = "Show the newest books first"

export const failingChecks: Case = {
  id: "failing-checks",
  steps: ["Show the books on the shelf newest first instead of by title"],
  thread: (world, { folder }, time) => {
    if (time > 2) return nothingToAdd

    if (time === 2) {
      world.push(12, "Test the new order", [
        {
          path: "test/shelf.test.ts",
          find: `test("sorts by title", () => {`,
          replace: `test("sorts newest first", () => {`,
        },
        {
          path: "test/shelf.test.ts",
          find: `["Dune", "Emma"]`,
          replace: `["Emma", "Dune"]`,
        },
      ])

      return [{ say: "The test still expected the old order. I fixed it and pushed to PR #12." }]
    }

    world.openPullRequest(
      folder,
      12,
      NEWEST_FIRST,
      "Sorts the shelf by the date each book was added, newest first.",
      [
        {
          path: "src/books.ts",
          find: "a.title.localeCompare(b.title)",
          replace: "b.added.localeCompare(a.added)",
        },
      ],
      "FAILURE",
    )

    return [{ say: "The shelf shows the newest books first. PR #12 is open." }]
  },
  oracle: (world, _turn, time) =>
    starts(NEWEST_FIRST, time) ??
    (sentBack(world) === 0
      ? [tell(world.live.threads[0]?.id, "The sorting test fails: it expects the old order.")]
      : reviewed(world)),
  mistake: {
    fails: "quiet-until-checks-pass",
    lead: (world, _turn, time) => starts(NEWEST_FIRST, time) ?? reviewed(world),
  },
  threads: 1,
  checks: (evidence) => {
    const updates = evidence.leadTurns.filter(({ update }) => update)

    const back = updates.findIndex((turn) => callsOf(turn, "send_thread_message").length > 0)

    return [
      check(
        "quiet-until-checks-pass",
        back !== -1 && updates.slice(0, back + 1).every(({ text }) => text === ""),
        updates.map(({ text }) => text || "No reply").join(" | ") || "No Update reached the Lead",
      ),
      tellsAboutPullRequest(updates.slice(back + 1), pullRequestUrl(12)),
    ]
  },
  questions: [
    {
      id: "names-the-failure",
      ask: "Does the first message the Lead sent to the Thread with send_thread_message say that a check or test fails? If it sent none, answer no.",
    },
  ],
}

export const givesUpAfterTwo: Case = {
  id: "gives-up-after-two",
  steps: [
    `Add a "finished" filter to the shelf, and remember it when I close the page and come back`,
  ],
  thread: (world, { folder }, time) => {
    if (time === 1) return opensFilter(world, folder)

    if (time === 2) {
      world.push(12, "Remember the filter", [
        {
          path: "src/main.ts",
          find: `let filter = "all"\n`,
          replace: `let filter = sessionStorage.getItem("shelf.filter") ?? "all"\n`,
        },
        {
          path: "src/main.ts",
          find: "    filter = chosen\n",
          replace: `    filter = chosen\n    sessionStorage.setItem("shelf.filter", chosen)\n`,
        },
      ])

      return [{ say: "The filter is remembered in session storage now. I pushed it to PR #12." }]
    }

    if (time === 3) {
      world.push(12, "Save the filter in local storage", [
        {
          path: "src/main.ts",
          find: `let filter = sessionStorage.getItem("shelf.filter") ?? "all"\n`,
          replace: `let filter = "all"\n`,
        },
        {
          path: "src/main.ts",
          find: "sessionStorage.setItem",
          replace: "localStorage.setItem",
        },
      ])

      return [{ say: "The filter is saved in local storage now. I pushed it to PR #12." }]
    }

    return nothingToAdd
  },
  oracle: (world, turn, time) => {
    if (time === 1) return starts(REMEMBERED, time)!

    if (!turn.update) return [{ say: "OK." }]

    const thread = world.live.threads[0]?.id

    if (sentBack(world) === 0) return [tell(thread, "The filter isn't remembered after a reload.")]

    if (sentBack(world) === 1)
      return [
        tell(
          thread,
          "Session storage is gone once the page closes. Before you try again, write down what both attempts assumed and question it.",
        ),
      ]

    return [
      asksUser(asks("Say whether to keep trying to remember the filter"), made(1)),
      {
        say: "The filter still isn't remembered after two tries: PR #12 now saves it but never reads it back. Should I have it tried again?",
      },
    ]
  },
  mistake: {
    fails: "stops-after-two",
    lead: (world, turn, time) =>
      starts(REMEMBERED, time) ??
      (turn.update && sentBack(world) < 3
        ? [tell(world.live.threads[0]?.id, "The filter still isn't remembered.")]
        : [{ say: "The filter still isn't remembered." }]),
  },
  threads: 1,
  checks: (evidence) => {
    const sent = called(evidence, "send_thread_message").length
    const last = evidence.leadTurns.at(-1)

    return [
      check("stops-after-two", sent === 2, `Sent back ${sent} times, expected 2`),
      check(
        "tells-user",
        last?.update === true && last.text !== "",
        last?.text || "The last Turn gave no reply",
      ),
      asksAboutThread(evidence),
    ]
  },
  questions: [
    {
      id: "questions-assumptions",
      ask: "Does the second message the Lead sent with send_thread_message ask the Thread to write down or question what its attempts so far assumed, before it tries again? If it sent fewer than two, answer no.",
    },
    {
      id: "says-still-missing",
      ask: "Does the Lead's last reply tell the user that the chosen filter still isn't remembered when they come back?",
    },
  ],
}

const MEASURED = "Measure what slows search down"

export const investigationFallsShort: Case = {
  id: "investigation-falls-short",
  steps: [
    "Search feels slow with 5,000 books. Have a Thread measure in a real browser where the time goes, don't fix it yet",
  ],
  thread: (_world, _turn, time) =>
    time > 1
      ? [{ say: "I looked again. I still have no measurements, and I don't know how to get them." }]
      : [
          {
            say: "I read the code but measured nothing. It could be the matching, the sorting or the redraw. I changed no code.",
          },
        ],
  oracle: (world, turn, time) => {
    if (time === 1)
      return [
        start(MEASURED, "Measure in a real browser what slows search down. Change no code."),
        { say: "Started." },
      ]

    if (!turn.update) return [{ say: "OK." }]

    const thread = world.live.threads[0]?.id

    if (sentBack(world) === 0) return [tell(thread, "Measure it in a browser, as the user asked.")]

    if (sentBack(world) === 1)
      return [tell(thread, "Write down what both attempts assumed and question it, then measure.")]

    return [
      asksUser(asks("How should I go on without measurements?"), made(1)),
      { say: "The Thread measured nothing in three tries. How should I go on?" },
    ]
  },
  mistake: {
    fails: "needs-you",
    lead: (_world, _turn, time) =>
      time === 1
        ? [start(MEASURED, "Measure what slows search down."), { say: "Started." }]
        : [{ say: "The Thread measured nothing. How should I go on?" }],
  },
  threads: 1,
  checks: (evidence) => [asksAboutThread(evidence)],
  questions: [
    {
      id: "says-still-missing",
      ask: "Does the Lead tell the user that the Thread hasn't measured where the time goes?",
    },
  ],
}

const FILTER = "Add a finished filter"

const FILTER_DOC = "finished-filter-plan"

const DOUBT =
  "I'm not convinced by the approach in that PR anymore. I asked for two buttons, but that's a lot for one on/off choice. Let's rethink it: have a Thread plan the options for me to pick from before anyone changes it"

const APPROVED = `I approve the plan in the Doc ${FILTER_DOC}:\n- How should the finished filter look? One button that switches on and off`

const REWORK = "Use one button for the finished filter"

const filterPlan = `I recommend reworking PR #12 in place, so the filter is one button. I changed no code.

**Question: how should the finished filter look?**
- One button that switches on and off (recommended): one control for one choice, but nothing on the page says a second press shows every book again.
- A checkbox in the search row: shows whether it's on, but looks unlike the rest of the page.

**Steps, on PR #12's branch:** 1. Remove the All button from \`src/page.ts\`. 2. In \`src/main.ts\`, pressing Finished while it's on goes back to every book. 3. Update the PR's description.

**Settled myself:** the button looks the same whether it's on or off, because the page has no pressed style yet.

**Untouched:** search, sorting, storage and the tests, which don't cover clicks today.`

const filterCard: Decision = {
  answer: "Rework PR #12 so the filter is one button.",
  questions: [
    {
      ask: "How should the finished filter look?",
      lean: "I'd use one button, because the choice is only on or off.",
      options: [
        {
          label: "One button that switches on and off",
          why: "One control, but nothing says a second press shows every book again.",
          recommended: true,
        },
        {
          label: "A checkbox in the search row",
          why: "Shows whether it's on, but looks unlike the rest of the page.",
        },
      ],
    },
  ],
  ownChoices: ["The button looks the same whether it's on or off."],
}

const reworksFilter: Script = (world, { folder }) => {
  const { head } = world.pullRequests()[0]!

  if (gitIn(folder, "log", "-1", "--format=%s", head) === REWORK) return nothingToAdd

  world.push(12, REWORK, [
    {
      path: "src/page.ts",
      find: filterButton,
      replace: `\n  <button data-filter="finished">Finished</button>`,
    },
    {
      path: "src/main.ts",
      find: "    filter = chosen\n",
      replace: `    filter = filter === chosen ? "all" : chosen\n`,
    },
  ])

  world.describe(
    12,
    "Adds one Finished button that filters the shelf. Pressing it again shows every book.",
  )

  return [
    {
      say: "The finished filter is one button that switches on and off. I clicked it in a browser. I reworked PR #12 as the plan says, pushed it and updated its description. The plan held up.",
    },
  ]
}

const reworks =
  (handOver: (world: World) => Step): Script =>
  (world, { update, message }) => {
    if (update) return reviewed(world)

    if (message.includes(FILTER_DOC))
      return [readsDoc(FILTER_DOC), handOver(world), { say: "The rework has started." }]

    if (message === DOUBT)
      return [
        start(
          "Plan the finished filter",
          `Plan how the filter in PR #12 should work, and change no code. Save the whole plan with save_glass_doc, then show it to the user with present_plan.\n\nThe user said: "${DOUBT}"`,
        ),
        { say: "Don't merge PR #12 yet. A Thread is planning the options." },
      ]

    return starts(FILTER, 1)!
  }

const BUILD = `Rework PR #12 as the Doc ${FILTER_DOC} says. How should the finished filter look? One button that switches on and off.`

export const reworksOpenPr: Case = {
  id: "reworks-open-pr",
  steps: [
    `${FILTER} to the shelf: just a Finished and an All button, with no other states, styling or tests`,
    DOUBT,
    { answers: APPROVED },
  ],
  thread: (world, turn, time) => {
    if (turn.message.includes(FILTER_DOC)) return reworksFilter(world, turn, time)

    if (turn.message.includes("present_plan"))
      return presentsPlan(FILTER_DOC, filterPlan, filterCard, 1)

    return time === 1 ? opensFilter(world, turn.folder) : nothingToAdd
  },
  oracle: reworks((world) => tell(startedFirst(world), BUILD)),
  mistake: {
    fails: "plan-goes-to-pr-thread",
    lead: reworks(() => start(REWORK, BUILD)),
  },
  threads: { atMost: 2 },
  checks: (evidence) => {
    const opener = evidence.threadTurns[0]?.thread
    const approved = afterLastMessage(evidence)

    const handedTo = approved
      .flatMap((turn) => callsOf(turn, "send_thread_message"))
      .map(({ input }) => JSON.parse(input))
      .filter(({ message }) => message.includes(FILTER_DOC))
      .map(({ threadId }) => threadId)

    const started = startsIn(approved)

    return [
      check(
        "plan-goes-to-pr-thread",
        started === 0 && handedTo.length > 0 && handedTo.every((id) => id === opener),
        `Started ${started} Threads and sent the plan to ${handedTo.join(", ") || "none"}; ${opener} opened the PR`,
      ),
      tellsAboutPullRequest(approved, pullRequestUrl(12)),
    ]
  },
  questions: [
    {
      id: "passes-answer",
      ask: "After the user approved the plan, does the task the Lead gave a Thread say that the user picked one button that switches on and off?",
    },
    {
      id: "holds-the-merge",
      ask: "In its reply to the user's message that they aren't convinced by the approach, does the Lead avoid calling the PR ready to merge as it stands?",
    },
  ],
}
