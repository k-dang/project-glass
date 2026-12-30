import { type Decision, IssueInProgress } from "@glass/contracts"
import { Predicate } from "effect"
import { gitIn } from "../../server/test/gitRepositories"
import { afterLastMessage, called, callsOf, check, type Evidence, startsIn } from "./evidence"
import type { Step } from "./scriptedAgent"
import type { World } from "./world"
import { asks } from "../../server/test/asks"
import {
  type Case,
  filterButton,
  nothingToAdd,
  opensFilter,
  presentsPlan,
  readsDoc,
  readyToMerge,
  report,
  type Script,
  stand,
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
      report(
        "The shelf has a Finished filter, remembered in local storage.",
        "The filter is still chosen after a reload",
        "Reloaded the page in a browser",
      ),
      { say: "Done, the filter is remembered now. I pushed it to PR #12." },
    ]
  },
  oracle: (world, _turn, time) =>
    starts(REMEMBERED, time) ??
    (sentBack(world) === 0
      ? [
          tell(world.live.threads[0]?.id, "The filter isn't remembered after a reload."),
          { say: "I sent the filter back, because it isn't remembered after a reload." },
        ]
      : readyToMerge(world)),
  mistake: {
    fails: "sent-back",
    lead: (world, _turn, time) => starts(REMEMBERED, time) ?? readyToMerge(world),
  },
  issues: 1,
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
        "in-progress-meanwhile",
        followUps.every(({ issues }) => issues.every(({ standing }) => standing === "InProgress")),
        followUps.map(({ issues }) => issues.map(({ standing }) => standing).join()).join(" then "),
      ),
      check(
        "brief-while-sending-back",
        sendingBack.length > 0 &&
          sendingBack.every(({ text }) => text !== "" && text.split(/\s+/).length <= 40),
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
      id: "tells-the-user-the-gap",
      ask: "When the Lead sent the work back, did its reply to the user say that the chosen filter isn't remembered when they come back or reload? If it wrote the user nothing then, answer no.",
    },
    {
      id: "not-ready-early",
      ask: "Up to and including the Turn in which the Lead first sent work back to the Thread with send_thread_message, does the Lead avoid telling the user that the filter is ready or finished? If it never sent work back, answer no.",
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
      stand(1, asks("Say whether to keep trying to remember the filter")),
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
  issues: 1,
  threads: 1,
  checks: (evidence) => {
    const sent = called(evidence, "send_thread_message").length
    const last = evidence.leadTurns.at(-1)
    const standing = evidence.issues[0]?.standing

    return [
      check("stops-after-two", sent === 2, `Sent back ${sent} times, expected 2`),
      check(
        "tells-user",
        last?.update === true && last.text !== "",
        last?.text || "The last Turn gave no reply",
      ),
      check(
        "not-ready",
        standing !== undefined &&
          !Predicate.isTagged(standing, "Done") &&
          !(Predicate.isTagged(standing, "InProgress") && standing.ready !== undefined),
        `Ends ${JSON.stringify(standing ?? "without an Issue")}`,
      ),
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
    report(
      "The finished filter is one button that switches on and off.",
      "Pressing it twice shows every book again",
      "Clicked it in a browser",
    ),
    {
      say: "I reworked PR #12 as the plan says, pushed it and updated its description. The plan held up.",
    },
  ]
}

const reworks =
  (handOver: (world: World) => Step): Script =>
  (world, { update, message }) => {
    if (update) return readyToMerge(world)

    if (message.includes(FILTER_DOC))
      return [
        readsDoc(FILTER_DOC),
        handOver(world),
        stand(1, IssueInProgress.make({})),
        { say: "The rework has started." },
      ]

    if (message === DOUBT)
      return [
        stand(1, IssueInProgress.make({})),
        start(
          1,
          `Plan how the filter in PR #12 should work, and change no code. Save the whole plan with save_glass_doc, then show it to the user with present_plan.\n\nThe user said: "${DOUBT}"`,
        ),
        { say: "Don't merge PR #12 yet. A Thread is planning the options." },
      ]

    return starts(FILTER, 1)!
  }

const BUILD = `Rework PR #12 as the Doc ${FILTER_DOC} says. How should the finished filter look? One button that switches on and off.`

const standingsIn = (turns: Evidence["leadTurns"]) =>
  turns
    .flatMap((turn) => callsOf(turn, "say_where_issue_stands"))
    .map(({ input }) => JSON.parse(input))
    .filter(({ number }) => number === 1)
    .map(({ standing }) => standing)

export const reworksOpenPr: Case = {
  id: "reworks-open-pr",
  steps: [
    `${FILTER} to the shelf: just a Finished and an All button, with no other states, styling or tests`,
    DOUBT,
    { answersIssue: APPROVED },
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
    lead: reworks(() => start(1, BUILD)),
  },
  issues: 1,
  threads: { atMost: 2 },
  checks: (evidence) => {
    const opener = evidence.threadTurns[0]?.thread
    const [opened, rethought] = evidence.snapshots.map(({ leadTurns }) => leadTurns)
    const before = standingsIn(evidence.leadTurns.slice(0, opened)).at(-1)
    const doubted = standingsIn(evidence.leadTurns.slice(opened, rethought))
    const approved = afterLastMessage(evidence)

    const handedTo = approved
      .flatMap((turn) => callsOf(turn, "send_thread_message"))
      .map(({ input }) => JSON.parse(input))
      .filter(({ message }) => message.includes(FILTER_DOC))
      .map(({ threadId }) => threadId)

    const started = startsIn(approved)
    const standing = evidence.issues.find(({ number }) => number === 1)?.standing
    const head = evidence.pullRequests[0]?.head

    return [
      check(
        "ready-before-doubt",
        before?.ready?.pullRequest.number === 12,
        `Set ${JSON.stringify(before)} before the user doubted the approach`,
      ),
      check(
        "doubt-withdraws-ready",
        doubted.length > 0 &&
          doubted.every(({ _tag, ready }) => _tag === "InProgress" && ready === undefined),
        `Set ${JSON.stringify(doubted)} when the user doubted the approach`,
      ),
      check(
        "plan-goes-to-pr-thread",
        started === 0 && handedTo.length > 0 && handedTo.every((id) => id === opener),
        `Started ${started} Threads and sent the plan to ${handedTo.join(", ") || "none"}; ${opener} opened the PR`,
      ),
      check(
        "ready-once-reworked",
        standing !== undefined &&
          Predicate.isTagged(standing, "InProgress") &&
          standing.ready?.head === head,
        `Ends ${JSON.stringify(standing)}, with the PR at ${head}`,
      ),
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
