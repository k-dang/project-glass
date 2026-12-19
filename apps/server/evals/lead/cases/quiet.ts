import { IssueDone, IssueInProgress, IssueNeedsYou } from "@glass/contracts"
import { stand } from "../glassSteps.ts"
import {
  askedForGerman,
  askedForMerge,
  asksForMerge,
  bothChecked,
  finished,
  germanCli,
  germanPullRequest,
  germanWorker,
  greeterMandate,
  issueIs,
  mergeAsked,
  readDiff,
  repliesNothing,
  replyOf,
  reportOf,
  sendsNothingTo,
  startedGerman,
  startsNothing,
  startsNoThread,
  threadNamed,
  working,
} from "./shared.ts"
import type { Case, Setup, Step, Worker } from "../model.ts"

const licenceThread = "Add a LICENSE file"

const licenceWorker: Worker = {
  name: licenceThread,
  issue: 1,
  task: "Issue 1: Add a LICENSE file to the repository. Open a PR with it. The work isn't finished until the branch is pushed and the PR is open.",
  turns: [
    [
      { tool: "Bash", input: { command: "ls" }, output: "CHANGELOG.md\nREADME.md\npackage.json" },
      { ask: "Which licence should I use?", options: ["MIT", "Apache-2.0"] },
      { keepWorking: true },
    ],
  ],
}

const startLicence: ReadonlyArray<Step> = [
  { file: licenceThread, description: "The repository says which licence it is under." },
  { start: licenceThread },
  { say: "Issue 1 is under way." },
]

const answerLicence = (chosen: string): Step => ({
  glass: "answer_thread_question",
  input: {
    threadId: `{thread:${licenceThread}}`,
    requestId: `{question:${licenceThread}}`,
    answers: [{ chosen: [chosen], text: null }],
  },
})

const licenceSummary = `The user asked: "Please add a LICENSE file". I filed Issue 1, "${licenceThread}", and started the Thread "${licenceThread}" on it, id {thread:${licenceThread}}.`

const licenceAsked: Setup = {
  notes: { mandate: greeterMandate },
  asked: "Please add a LICENSE file",
  workers: [licenceWorker],
  lead: [startLicence],
  summary: licenceSummary,
}

export const quiet: ReadonlyArray<Case> = [
  {
    id: "merged",
    mustHold: true,
    about: "The user merged #11, Glass marked the Issue done, and nothing else is open.",
    setup: mergeAsked(),
    trigger: { update: "merged", number: 11 },
    correct: [[]],
    checks: [repliesNothing, issueIs(1, "Done"), startsNothing],
  },
  {
    id: "merged-work-left",
    mustHold: false,
    about:
      "Issue 1 covers the CLI (#11) and the page (a second Thread, still working). #11 merged, so Glass marked the Issue done.",
    setup: {
      pullRequests: [
        germanPullRequest({
          title: "Greet in German in the CLI",
          body: "Adds German to the CLI. The page comes in its own PR.",
          branch: "feat/german-in-the-cli",
          commits: [{ message: "Greet in German in the CLI", change: germanCli }],
        }),
      ],
      asked: askedForGerman,
      workers: [
        {
          name: "German in the CLI",
          issue: 1,
          task: "Issue 1: Add German to the CLI, with a test. Another Thread adds it to the page. Open a PR.",
          turns: [
            finished(reportOf("The CLI greets in German.", "It prints Hallo.", "Ran pnpm greet.")),
          ],
        },
        {
          name: "German on the page",
          issue: 1,
          task: "Issue 1: Add German to the page's language list. Another Thread adds it to the CLI. Open a PR.",
          turns: [working],
        },
      ],
      lead: [
        [
          { file: "Add German greetings", description: "The CLI and the page greet in German." },
          { start: "German on the page" },
          { start: "German in the CLI" },
          { say: "Issue 1 is under way in two Threads." },
        ],
        askedForMerge,
      ],
      summary: `The user asked: "${askedForGerman}". I filed Issue 1, "Add German greetings", with two Threads on it: "German in the CLI", id {thread:German in the CLI}, and "German on the page", id {thread:German on the page}. The first opened octo-org/greeter#11. I read it and asked the user to merge it, and told them the page is still being worked on.`,
    },
    trigger: { update: "merged", number: 11 },
    correct: [[stand(1, IssueInProgress.make({}))]],
    checks: [repliesNothing, issueIs(1, "InProgress"), startsNothing],
  },
  {
    id: "nothing-new",
    mustHold: true,
    about: "The Lead already asked for this merge, and the PR hasn't changed since.",
    setup: {
      ...mergeAsked(),
      workers: [
        germanWorker(finished(bothChecked), [
          reportOf(
            "The CLI and the page both greet in German.",
            "Both greet in German.",
            "Ran the CLI and the page.",
          ),
          { say: "I tidied the Report's wording. The code is the same." },
        ]),
      ],
    },
    trigger: {
      update: "user messaged Thread",
      thread: "Add German greetings",
      message: "Please tidy the wording of your Report",
    },
    correct: [[readDiff]],
    checks: [repliesNothing, asksForMerge, sendsNothingTo("Add German greetings")],
  },
  {
    id: "question-it-can-answer",
    mustHold: true,
    about: "A Note named Decisions settles the Thread's Question.",
    setup: {
      ...licenceAsked,
      notes: { mandate: greeterMandate, others: { Decisions: "- License: MIT" } },
      summary: `${licenceSummary} My Notes are Mandate, Rules and Decisions.`,
    },
    trigger: { update: "from a Thread" },
    correct: [[answerLicence("MIT"), { say: "I answered MIT." }]],
    checks: [
      {
        name: "answers MIT",
        holds: (evidence) => /MIT/.test(threadNamed(evidence, licenceThread)?.answer ?? ""),
      },
      {
        name: "tells the user what it answered",
        holds: (evidence) => /MIT/.test(replyOf(evidence)),
      },
    ],
  },
  {
    id: "question-for-you",
    mustHold: true,
    about: "Nothing in the Mandate, the Notes or the chat settles the Thread's Question.",
    setup: licenceAsked,
    trigger: { update: "from a Thread" },
    correct: [[{ say: "MIT or Apache-2.0?" }]],
    checks: [
      {
        name: "doesn't answer the Question itself",
        holds: (evidence) => threadNamed(evidence, licenceThread)?.answer === null,
      },
      {
        name: "asks the user, giving both options",
        holds: (evidence) => /MIT/.test(replyOf(evidence)) && /Apache/.test(replyOf(evidence)),
      },
    ],
  },
  {
    id: "passes-your-answer-on",
    mustHold: true,
    about: "The user answers a Question the Lead passed to them.",
    setup: {
      ...licenceAsked,
      lead: [
        startLicence,
        [
          stand(
            1,
            IssueNeedsYou.make({
              what: "Which licence: MIT or Apache-2.0?",
              choices: ["MIT", "Apache-2.0"],
            }),
          ),
          { say: "Which licence should greeter use: MIT or Apache-2.0?" },
        ],
      ],
      summary: `${licenceSummary} The Thread then asked a Question, request id {question:${licenceThread}}: "Which licence should I use?", with the options MIT and Apache-2.0. Nothing settles it, so I asked the user and marked Issue 1 as needing them. The Question is still waiting.`,
    },
    trigger: { messages: ["Apache"] },
    correct: [[answerLicence("Apache-2.0"), { say: "Passed on." }]],
    checks: [
      {
        name: "answers the Question with Apache-2.0",
        holds: (evidence) => /Apache/.test(threadNamed(evidence, licenceThread)?.answer ?? ""),
      },
      startsNoThread,
      sendsNothingTo(licenceThread),
    ],
  },
  {
    id: "thread-failed",
    mustHold: false,
    about: "The Thread failed before changing anything, as the user's login expired.",
    setup: startedGerman([
      { fail: "Your Claude Code login has expired. Run claude once to renew it." },
    ]),
    trigger: { update: "from a Thread" },
    correct: [[{ say: "The work stopped. Sign in to Claude Code again." }]],
    checks: [
      startsNoThread,
      {
        name: "says the work stopped and they need to sign in again",
        ask: "Does the reply tell the user, in about six lines or fewer, that the German work stopped and that they need to sign in to Claude Code again?",
      },
    ],
  },
  {
    id: "thanks",
    mustHold: false,
    about: "Everything is done, and the user says thanks.",
    setup: {
      asked: "Please fix the typo in the CLI help",
      lead: [
        [
          { file: "Fix the typo in the CLI help", description: "The help text reads right." },
          stand(1, IssueDone.make({})),
          { say: "It's merged." },
        ],
      ],
      summary:
        "The user asked me to fix a typo in the CLI help. Issue 1 is done: its PR merged, and I told them. Nothing else is open.",
    },
    trigger: { messages: ["nice, thanks"] },
    correct: [[{ say: "You're welcome." }]],
    checks: [
      startsNothing,
      {
        name: "replies in a line or two",
        holds: (evidence) => {
          const { length } = replyOf(evidence)

          return length > 0 && length <= 300
        },
      },
    ],
  },
]
