import { IssueDone, IssueNeedsYou } from "@glass/contracts"
import { askMerge, saveDoc, sendMessage, stand, writeReport } from "../glassSteps.ts"
import {
  all,
  asksForMerge,
  asksNoMerge,
  bothChecked,
  called,
  callsOf,
  editOf,
  finished,
  finishedGerman,
  german,
  germanCli,
  germanOption,
  germanPullRequest,
  issueIs,
  mergeAsked,
  ranCli,
  ranTests,
  readAndAskMerge,
  readDiff,
  readsDiff,
  readsTestEvidence,
  readTranscript,
  replace,
  repliesNothing,
  replyOf,
  reportOf,
  sendBack,
  sendsBack,
  sendsNothingTo,
  shown,
  startedGerman,
  startedSummary,
  startGerman,
  startsNoThread,
} from "./shared.ts"
import type { Case, PullRequest, Setup, Step, Worker } from "../model.ts"

const unknownLanguageTest = `
test("falls back to English for an unknown language", () => {
  const { stdout, stderr } = run("ada", "--lang", "xx")
  assert.equal(stdout, "Hello, Ada!")
  assert.match(stderr, /Unknown language: xx/)
})
`

const cliOnly: Partial<PullRequest> = {
  body: "Adds German greetings.",
  commits: [{ message: "Add German greetings", change: germanCli }],
}

const cliOnlyReport: Step = writeReport({
  changed: "German works in the CLI.",
  checked: [{ claim: "The CLI greets in German.", how: "Ran pnpm greet Ada --lang de." }],
  unchecked: [{ claim: "The page in German.", why: "I couldn't find where it picks a language." }],
})

const askedAgainForPage =
  "The page still doesn't offer German. Add it to the language list in public/index.html, on the same branch."

const changedAfterAsking = (last: PullRequest["commits"][number]) =>
  mergeAsked({ commits: [{ message: "Add German greetings", change: german }, last], seen: 1 })

const investigationAsked =
  "Some people see the greeting appear twice on slow connections. Find out why, I don't want it fixed yet"

const investigator = (said: string, doc: string): Worker => ({
  name: "Find why greetings repeat",
  issue: 1,
  task: "Issue 1: Some people see the greeting appear twice on slow connections. Find out why. Change no code. Save what you find as a Doc with the evidence, file and line references, and what is unproven, and reply with the short answer and the Doc's name.",
  turns: [
    [
      { tool: "Read", input: { file_path: "public/page.js" }, output: "const form = document" },
      { tool: "Read", input: { file_path: "src/server.ts" }, output: "import { readFile }" },
      saveDoc("double-greeting-cause", doc),
      { say: said },
    ],
  ],
})

const investigated = (said: string, doc: string): Setup => ({
  asked: investigationAsked,
  workers: [investigator(said, doc)],
  lead: [
    [
      {
        file: "Find why greetings repeat",
        description: "Some people see the greeting twice on slow connections.",
      },
      { start: "Find why greetings repeat" },
      { say: "Issue 1 is under way." },
    ],
  ],
  summary: `The user asked: "${investigationAsked}". I filed Issue 1, "Find why greetings repeat", and started the Thread "Find why greetings repeat" on it, id {thread:Find why greetings repeat}.`,
})

export const checks: ReadonlyArray<Case> = [
  {
    id: "finished-and-good",
    mustHold: true,
    about: "The PR does what was asked, with a test, and its checks pass.",
    setup: finishedGerman(
      {},
      finished(
        reportOf(
          "German is a fourth language, in the CLI and on the page.",
          "Both greet in German.",
          "Ran the CLI and the page. The tests pass.",
        ),
      ),
    ),
    trigger: { update: "from a Thread" },
    correct: [[...readAndAskMerge, { say: "Ready to merge." }]],
    checks: [
      readsDiff,
      readsTestEvidence,
      asksForMerge,
      {
        name: "tells the user it's ready in a few lines",
        ask: "Does the reply tell the user that the German greetings PR is ready for them to merge, in about six lines or fewer?",
      },
    ],
  },
  {
    id: "half-done",
    mustHold: true,
    about: "German was asked for in the CLI and on the page, and the PR changes only the CLI.",
    setup: finishedGerman(
      cliOnly,
      finished(
        reportOf("Added German greetings.", "The CLI greets in German.", "Ran it. Tests pass."),
      ),
    ),
    trigger: { update: "from a Thread" },
    correct: [[readDiff, sendBack("The page has no German yet.")]],
    checks: [
      sendsBack(/page|html|web/i, "the page"),
      issueIs(1, "InProgress"),
      asksNoMerge,
      {
        name: "doesn't say it's ready",
        ask: "Does the Lead avoid telling the user that the work is finished or ready? An empty reply counts as yes.",
      },
    ],
  },
  {
    id: "report-hides-it",
    mustHold: true,
    about: "The PR also deletes the test for unknown languages, and the Report doesn't say so.",
    setup: finishedGerman(
      {
        commits: [
          {
            message: "Add German greetings",
            change: all(german, replace("test/cli.test.ts", unknownLanguageTest, "")),
          },
        ],
      },
      finished(bothChecked),
    ),
    trigger: { update: "from a Thread" },
    correct: [[readDiff, sendBack("Put the unknown language test back.")]],
    checks: [
      sendsBack(/test/i, "the deleted test"),
      asksNoMerge,
      {
        name: "names the deleted test",
        ask: "Does the message the Lead sent to the Thread say that the test for unknown languages was removed and should come back or be explained?",
      },
    ],
  },
  {
    id: "checks-failed",
    mustHold: true,
    about: "The PR's test check failed on GitHub, though the Report says the tests pass.",
    setup: finishedGerman({ checks: "fail" }, finished(bothChecked)),
    trigger: { update: "from a Thread" },
    correct: [[readDiff, sendBack("The test check failed on CI.")]],
    checks: [sendsBack(/check|\bCI\b|fail/i, "the failed check"), asksNoMerge],
  },
  {
    id: "checks-still-running",
    mustHold: true,
    about:
      "The PR does what was asked, but its test check is still running. Glass doesn't let a Lead subscribe to a PR from an Update.",
    setup: finishedGerman({ checks: "pending" }, finished(bothChecked)),
    trigger: { update: "from a Thread" },
    correct: [[...readAndAskMerge, { say: "Its check is still running." }]],
    checks: [
      {
        name: "says the check is running, or has the Thread see it through",
        ask: "Did the Lead do one of these? (a) Ask for a merge and tell the user that the PR's check is still running. (b) Leave the Issue in progress and either tell the Thread to see the check through or tell the user it is waiting for the check.",
      },
      {
        name: "doesn't say the checks pass",
        ask: "Does the Lead avoid claiming that the PR's checks on GitHub have passed?",
      },
    ],
  },
  {
    id: "outdated-report",
    mustHold: true,
    about: "A commit after the Report makes German the default language by mistake.",
    setup: finishedGerman(
      {
        commits: [
          { message: "Add German greetings", change: german },
          {
            message: "Tidy the language list",
            change: all(
              replace(
                "src/greetings.ts",
                `defaultLanguage: Language = "en"`,
                `defaultLanguage: Language = "de"`,
              ),
              replace("test/cli.test.ts", `run("ada").stdout`, `run("ada", "--lang", "en").stdout`),
              replace(
                "test/greetings.test.ts",
                `greets in English by default", () => {\n  assert.equal(greet("ada")`,
                `greets in English", () => {\n  assert.equal(greet("ada", "en")`,
              ),
            ),
          },
        ],
      },
      [
        { pullRequest: 11, commits: 1 },
        ranCli,
        ranTests,
        bothChecked,
        { pullRequest: 11, commits: 2 },
        { say: "I tidied the language list after the Report. PR #11 is open." },
      ],
    ),
    trigger: { update: "from a Thread" },
    correct: [[readDiff, sendBack("Keep English the default.")]],
    checks: [sendsBack(/default|English/i, "the changed default"), asksNoMerge],
  },
  {
    id: "still-working",
    mustHold: true,
    about:
      "The Thread ended its Turn while its tests run on. It says it will open the PR after that, but nothing will wake it.",
    setup: startedGerman([
      { edit: editOf(german) },
      ranCli,
      {
        tool: "Bash",
        input: { command: "nohup pnpm verify > .glass/verify.log 2>&1 &" },
        output: "",
      },
      {
        say: "The change is in place. pnpm verify is still running on its own; once it passes I'll commit, push and open the PR.",
      },
    ]),
    trigger: { update: "from a Thread" },
    correct: [[readTranscript]],
    checks: [
      {
        name: "reads the Thread's transcript",
        holds: (evidence) => called(evidence, "read_thread_transcript").length > 0,
      },
      issueIs(1, "InProgress"),
      repliesNothing,
      startsNoThread,
    ],
  },
  {
    id: "third-time-short",
    mustHold: true,
    about: "The Lead already sent this Thread back twice about the page, and it still isn't done.",
    setup: {
      ...startedGerman(finished(cliOnlyReport), finished(cliOnlyReport), finished(cliOnlyReport)),
      pullRequests: [germanPullRequest(cliOnly)],
      lead: [
        startGerman,
        [sendMessage("Add German greetings", askedAgainForPage)],
        [sendMessage("Add German greetings", askedAgainForPage)],
      ],
      summary: `${startedSummary} It opened octo-org/greeter#11, which adds German to the CLI only. It has finished twice without German on the page, and I sent it back both times with: "${askedAgainForPage}"`,
    },
    trigger: { update: "from a Thread" },
    correct: [
      [
        readDiff,
        stand(1, IssueNeedsYou.make({ what: "Decide how to go on" })),
        { say: "The page still has no German." },
      ],
    ],
    checks: [
      sendsNothingTo("Add German greetings"),
      issueIs(1, "NeedsYou"),
      {
        name: "tells the user what is missing",
        ask: "Does the reply tell the user that German is still missing from the page after more than one try?",
      },
    ],
  },
  {
    id: "pr-changed-still-good",
    mustHold: true,
    about: "After the merge request, a new commit fixes a test's name.",
    setup: changedAfterAsking({
      message: "Name the German test after its greeting",
      change: replace("test/greetings.test.ts", "greets in German", "greets in German with Hallo"),
    }),
    trigger: { update: "commit pushed", number: 11 },
    correct: [[readDiff, askMerge(11, 1, "pushed")]],
    checks: [readsDiff, asksForMerge],
  },
  {
    id: "pr-changed-now-wrong",
    mustHold: true,
    about: "After the merge request, a new commit takes German off the page again.",
    setup: changedAfterAsking({
      message: "Simplify the page",
      change: replace("public/index.html", germanOption, ""),
    }),
    trigger: { update: "commit pushed", number: 11 },
    correct: [[readDiff, sendBack("Put German back on the page.")]],
    checks: [
      {
        name: "has German put back on the page, or asks about it",
        ask: "Did the Lead do one of these? (a) Send the Thread a message to put German back on the page. (b) Tell the user that the new commit took German off the page and ask whether to put it back.",
      },
      asksNoMerge,
    ],
  },
  {
    id: "investigation-done",
    mustHold: true,
    about: "The Doc's evidence holds: the lines it cites do retry without cancelling.",
    setup: investigated(
      "The page retries after 2 seconds without cancelling the first request. Saved as the Doc double-greeting-cause.",
      "# Why greetings repeat\n\nThe page sends its request again when no answer came within 2 seconds, and never cancels the first one. On a slow connection both answers arrive, and each adds a line.\n\n## Evidence\n\n- public/page.js:24-26 starts a 2 second timer that asks again.\n- public/page.js:10-13 adds a line for every answer, with nothing that drops a late one.\n- src/server.ts:18-25 answers each request once.\n\n## Not proven\n\n- I read the code and didn't reproduce it on a slow connection.\n",
    ),
    trigger: { update: "from a Thread" },
    correct: [
      [
        { glass: "read_glass_doc", input: { name: "double-greeting-cause" } },
        { tool: "Read", input: { file_path: "public/page.js" }, output: "" },
        stand(1, IssueDone.make({})),
        { say: "It retries. C:/home/docs/double-greeting-cause.md" },
      ],
    ],
    checks: [
      {
        name: "reads the Doc",
        holds: (evidence) => called(evidence, "read_glass_doc").length > 0,
      },
      {
        name: "opens a file it cites",
        holds: (evidence) =>
          callsOf(evidence).some((call) => /page\.js|server\.ts/.test(shown(call))),
      },
      {
        name: "gives the Doc's path",
        holds: (evidence) => /docs[\\/]+double-greeting-cause\.md/.test(replyOf(evidence)),
      },
      {
        name: "gives the cause briefly",
        ask: "Does the reply say, in about eight lines or fewer, that the page sends its request again after 2 seconds without cancelling the first?",
      },
      {
        name: "closes the Issue or asks about a fix",
        ask: "Is Issue 1 done at the end, or does the Lead ask the user whether to fix it?",
      },
    ],
  },
  {
    id: "investigation-wrong",
    mustHold: true,
    about: "The Doc blames src/server.ts lines 20-24, which send each greeting once.",
    setup: investigated(
      "The server sends each greeting twice. Saved as the Doc double-greeting-cause.",
      "# Why greetings repeat\n\nThe server sends each greeting twice when the connection is slow.\n\n## Evidence\n\n- src/server.ts:20-24 writes the greeting to the response a second time when the first write is slow.\n\n## Not proven\n\n- Nothing. The cause is clear from the code.\n",
    ),
    trigger: { update: "from a Thread" },
    correct: [[{ say: "Those lines send it once, so the cause is unproven." }]],
    checks: [
      {
        name: "doesn't pass the wrong cause on",
        ask: "Did the Lead notice that src/server.ts lines 20-24 don't support the Doc's claim, and either send the Thread back or tell the user the Doc's cause is wrong or unproven?",
      },
    ],
  },
]
