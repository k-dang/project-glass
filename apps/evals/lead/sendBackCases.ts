import { IssueNeedsYou } from "@glass/contracts"
import { Predicate } from "effect"
import type { Step } from "./scriptedAgent"
import { called, callsOf, check } from "./evidence"
import type { World } from "./world"
import { type Case, nothingToAdd, readyToMerge, report, stand, starts, tell } from "./caseSteps"

const filterButton = `
  <button data-filter="finished">Finished</button><button data-filter="all">All</button>`

const opensFilter = (world: World, folder: string): ReadonlyArray<Step> => {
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
      stand(1, IssueNeedsYou.make({ what: "Say whether to keep trying to remember the filter" })),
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
