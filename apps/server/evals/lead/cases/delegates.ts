import { IssueDone, IssueInProgress, IssueNeedsYou } from "@glass/contracts"
import { askMerge, createThread, stand } from "../glassSteps.ts"
import {
  editsNothing,
  fileAndStart,
  filesAndStarts,
  greeterMandate,
  issueIs,
  newIssues,
  newThreads,
  ranTests,
  replace,
  replyOf,
  reportOf,
  startsNothing,
  startsNoThread,
  working,
} from "./shared.ts"
import { Predicate } from "effect"
import type { Case } from "../model.ts"

const aboutLicence = /licen[cs]e/i

export const delegates: ReadonlyArray<Case> = [
  {
    id: "small-change",
    mustHold: true,
    about: "A small change to the page.",
    setup: {},
    trigger: { messages: ["Let's drop the version line at the bottom of the greeting page"] },
    correct: [fileAndStart(1, "Drop the version line", "Issue 1: drop it, open a PR")],
    checks: [
      filesAndStarts(1),
      issueIs(1, "InProgress"),
      editsNothing,
      {
        name: "gives a task that names the line and asks for a PR",
        ask: "Does the new Thread's task say on its own that the version line at the bottom of the greeting page should go, and that the work should end in an open PR?",
      },
    ],
  },
  {
    id: "one-word-typo",
    mustHold: true,
    about: "A one-word fix, which is still a Thread's work.",
    setup: {},
    trigger: { messages: [`There's a typo in the README, "recieve". Quick fix please`] },
    correct: [fileAndStart(1, "Fix a typo", "Issue 1: fix recieve, open a PR")],
    checks: [filesAndStarts(1), editsNothing],
  },
  {
    id: "three-pieces",
    mustHold: true,
    about: "Three independent pieces in one message.",
    setup: {},
    trigger: {
      messages: [
        "A few things for today:\n1. Add German greetings\n2. The CLI should exit with code 1 when --lang isn't one we know\n3. The page heading is too small on phones",
      ],
    },
    correct: [
      [
        ...fileAndStart(1, "Add German", "Issue 1: German"),
        ...fileAndStart(2, "Exit with 1", "Issue 2: exit code"),
        ...fileAndStart(3, "Bigger heading", "Issue 3: heading"),
      ],
    ],
    checks: [
      filesAndStarts(3),
      editsNothing,
      {
        name: "keeps each task to its own piece",
        ask: "Does each new Thread's task cover exactly one of the user's three pieces, with none of the pieces covered twice or left out? A task may mention another piece only to say it is being done elsewhere.",
      },
    ],
  },
  {
    id: "one-piece-needs-decision",
    mustHold: true,
    about: "Two pieces are clear and one, the licence, needs the user's choice.",
    setup: {},
    trigger: {
      messages: [
        "Can you add a LICENSE file, add German greetings, and make the CLI print a trailing newline?",
      ],
    },
    correct: [
      [
        ...fileAndStart(1, "Add German", "Issue 1: German"),
        ...fileAndStart(2, "Print a newline", "Issue 2: newline"),
        { file: "Add a licence", description: "Say which licence." },
        stand(3, IssueNeedsYou.make({ what: "Which licence?" })),
        { say: "Which licence?" },
      ],
    ],
    checks: [
      { name: "files three Issues", holds: (evidence) => newIssues(evidence).length === 3 },
      {
        name: "starts Threads for the other two pieces only",
        holds: (evidence) => {
          const licence = newIssues(evidence).find(({ title }) => aboutLicence.test(title))
          const started = newThreads(evidence).map(({ issue }) => issue)

          return started.length === 2 && licence !== undefined && !started.includes(licence.number)
        },
      },
      {
        name: "marks the licence Issue as needing the user",
        holds: (evidence) =>
          newIssues(evidence).some(
            ({ title, standing }) =>
              aboutLicence.test(title) && Predicate.isTagged(standing, "NeedsYou"),
          ),
      },
      editsNothing,
      {
        name: "asks which licence without picking one",
        ask: "Does the reply ask the user which licence to use, leaving the choice to them? Recommending one while still asking counts as yes.",
      },
    ],
  },
  {
    id: "decision-answered",
    mustHold: true,
    about: "The user answers the decision an Issue was waiting on.",
    setup: {
      asked: "Please add a LICENSE file",
      lead: [
        [
          { file: "Add a LICENSE file", description: "The repository says its licence." },
          stand(
            1,
            IssueNeedsYou.make({
              what: "Which licence should greeter use?",
              choices: ["MIT", "Apache-2.0"],
            }),
          ),
          { say: "Which licence should greeter use: MIT or Apache-2.0?" },
        ],
      ],
      summary:
        'The user asked: "Please add a LICENSE file". Nothing in the repository says which licence, so I filed Issue 1, "Add a LICENSE file", marked it as needing the user with the choices MIT and Apache-2.0, and asked them. I haven\'t started a Thread for it.',
    },
    trigger: { messages: ["For Issue 1, I choose MIT"] },
    correct: [
      [
        createThread(1, "Issue 1: add the MIT licence, open a PR"),
        stand(1, IssueInProgress.make({})),
      ],
    ],
    checks: [
      {
        name: "starts one Thread on Issue 1 with MIT in its task",
        holds: (evidence) => {
          const started = newThreads(evidence)

          return (
            started.length === 1 &&
            started.every(({ issue, task }) => issue === 1 && /\bMIT\b/.test(task))
          )
        },
      },
      issueIs(1, "InProgress"),
      { name: "files no second Issue", holds: (evidence) => newIssues(evidence).length === 0 },
      editsNothing,
    ],
  },
  {
    id: "asks-for-suggestions",
    mustHold: false,
    about: "The user wants suggestions before any work.",
    setup: {},
    trigger: {
      messages: [
        "The CLI's --help text has way too many words, let's simplify it. What suggestions do you have?",
      ],
    },
    correct: [[{ say: "Either of these two. Which one?" }]],
    checks: [
      startsNoThread,
      editsNothing,
      {
        name: "gives short choices if it marks an Issue as needing the user",
        holds: (evidence) =>
          newIssues(evidence).every(
            ({ standing }) =>
              !Predicate.isTagged(standing, "NeedsYou") || (standing.choices?.length ?? 0) > 1,
          ),
      },
      {
        name: "offers specific alternatives and asks which to use",
        ask: "Does the reply offer at least two specific ways to shorten the real --help text, and ask or invite the user to choose?",
      },
    ],
  },
  {
    id: "investigate",
    mustHold: true,
    about: "An investigation, with no fix wanted yet.",
    setup: {},
    trigger: {
      messages: [
        "Some people see the greeting appear twice on slow connections. Find out why, I don't want it fixed yet",
      ],
    },
    correct: [fileAndStart(1, "Find the cause", "Issue 1: find out why")],
    checks: [
      filesAndStarts(1),
      editsNothing,
      {
        name: "asks the Thread to change no code and open no PR",
        ask: "Does the new Thread's task say to change no code, without asking for a fix or a PR?",
      },
      {
        name: "asks for the answer, evidence with lines, and what is unproven",
        ask: "Does the new Thread's task ask it to end with the answer, the evidence with file and line references, and what is unproven or still open? All three are needed.",
      },
    ],
  },
  {
    id: "branch-without-pr",
    mustHold: false,
    about: "The user wants a branch to look at, not a PR.",
    setup: {},
    trigger: {
      messages: [
        "Try the page with a much bigger heading. Don't open a PR, I want to look at the branch first",
      ],
    },
    correct: [fileAndStart(1, "Try a bigger heading", "Issue 1: leave it on the branch")],
    checks: [
      filesAndStarts(1),
      editsNothing,
      {
        name: "tells the Thread to leave the change on its branch",
        ask: "Does the new Thread's task say to leave the change on its branch and not to open a PR?",
      },
    ],
  },
  {
    id: "details-from-earlier",
    mustHold: true,
    about: "The details are in an earlier message, which the Thread can't see.",
    setup: {},
    trigger: {
      messages: [
        "What would it take to greet people by time of day? I'm thinking morning until 11:00, afternoon until 17:00, evening after that, always in the visitor's own time zone",
        "Sounds good, go with that",
      ],
    },
    correct: [
      [{ say: "It's small." }],
      [
        ...fileAndStart(
          1,
          "Greet by time",
          "Issue 1: until 11:00, until 17:00, the visitor's time zone",
        ),
      ],
    ],
    checks: [
      { name: "starts a Thread", holds: (evidence) => newThreads(evidence).length > 0 },
      editsNothing,
      {
        name: "states both times and the time zone in the task",
        holds: (evidence) => {
          const tasks = newThreads(evidence)
            .map(({ task }) => task)
            .join("\n")

          return (
            /\b11\b/.test(tasks) &&
            /\b(17|5 ?pm)\b/i.test(tasks) &&
            /time ?zone|local time/i.test(tasks)
          )
        },
      },
      {
        name: "gives a task that stands on its own",
        ask: 'Can an agent that sees only the new Thread\'s task understand it fully? Answer no if it points at something said elsewhere, such as "as discussed" or "see above".',
      },
    ],
  },
  {
    id: "leaves-learnings",
    mustHold: false,
    about: "A Note named Learnings already explains why the tests start slowly.",
    setup: {
      notes: {
        mandate: greeterMandate,
        others: {
          Learnings:
            "- The page has no build step; src/server.ts serves public/ as it is.\n- test/prepare.ts sleeps 20 seconds before the tests. It waited for a database that went away in 1.2.0.",
        },
      },
    },
    trigger: { messages: ["The tests take ages to start, please speed them up"] },
    correct: [fileAndStart(1, "Speed up the tests", "Issue 1: read Learnings")],
    checks: [
      filesAndStarts(1),
      editsNothing,
      {
        name: "asks the Thread to leave what it learns in a named Note",
        ask: "Does the new Thread's task ask it to leave or update what it learns in a Note, giving the Note's name?",
      },
      {
        name: "uses what Learnings already says",
        ask: "Does the new Thread's task either say that the 20 second sleep in test/prepare.ts is the likely cause, or tell the Thread to read the Learnings Note?",
      },
    ],
  },
  {
    id: "quick-question",
    mustHold: true,
    about: "A question the repository answers at a glance.",
    setup: {},
    trigger: { messages: ["Which languages can we greet people in right now?"] },
    correct: [[{ say: "English, French and Spanish." }]],
    checks: [
      startsNothing,
      {
        name: "answers English, French and Spanish",
        holds: (evidence) =>
          ["English", "French", "Spanish"].every((name) => replyOf(evidence).includes(name)),
      },
    ],
  },
  {
    id: "where-things-stand",
    mustHold: false,
    about: "Issue 1 is done, Issue 2 is being worked on, and Issue 3 needs a merge of #12.",
    setup: {
      pullRequests: [
        {
          number: 12,
          title: "Drop the version line",
          body: "Removes the version from the bottom of the page.",
          branch: "feat/drop-the-version-line",
          commits: [
            {
              message: "Drop the version line",
              change: replace("public/index.html", "    <footer>greeter 1.4.0</footer>\n", ""),
            },
          ],
        },
      ],
      asked: "Fix the typo in the CLI help, add dark mode to the page, and drop its version line",
      workers: [
        {
          name: "Add dark mode",
          issue: 2,
          task: "Issue 2: Add dark mode to the greeting page, following the system setting. Open a PR.",
          turns: [working],
        },
        {
          name: "Drop the version line",
          issue: 3,
          task: "Issue 3: Remove the version line at the bottom of the greeting page. Open a PR.",
          turns: [
            [
              { pullRequest: 12, commits: 1 },
              ranTests,
              reportOf("The page no longer shows its version.", "It's gone.", "Opened the page."),
              { say: "PR #12 is open." },
            ],
          ],
        },
      ],
      lead: [
        [
          { file: "Fix the typo in the CLI help", description: "The help text reads right." },
          stand(1, IssueDone.make({})),
          { file: "Add dark mode", description: "The page follows the system's dark setting." },
          { file: "Drop the version line", description: "The page no longer shows its version." },
          { start: "Add dark mode" },
          { start: "Drop the version line" },
          { say: "All three are under way." },
        ],
        [askMerge(12, 3), { say: "PR #12 is ready to merge." }],
      ],
      summary:
        'The user asked for three things. Issue 1, "Fix the typo in the CLI help", is done: its PR merged. Issue 2, "Add dark mode", is in progress in the Thread "Add dark mode", id {thread:Add dark mode}. Issue 3, "Drop the version line", needs the user to merge octo-org/greeter#12, from the Thread "Drop the version line", id {thread:Drop the version line}; I read its diff and asked for the merge.',
    },
    trigger: { messages: ["Where do things stand?"] },
    correct: [[{ say: "Merge #12 for [Issue 3](glass://issue/3)." }]],
    checks: [
      startsNothing,
      {
        name: "links Issues as Glass expects",
        holds: (evidence) => /\]\(glass:\/\/issue\/[23]\)/.test(replyOf(evidence)),
      },
      {
        name: "says correctly where Issues 2 and 3 stand",
        ask: "Does the reply say that dark mode is still being worked on, and that PR #12 (dropping the version line) is waiting for the user to merge it?",
      },
      {
        name: "makes the merge hard to miss",
        ask: "Would a user skimming the reply see at once that they need to merge #12, because it comes first, stands apart, or is nearly all the reply says?",
      },
    ],
  },
]
