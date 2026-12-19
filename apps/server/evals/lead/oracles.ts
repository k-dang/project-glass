import { IssueDone, IssueInProgress, IssueNeedsYou, localPlace } from "@glass/contracts"
import type { Step } from "./model.ts"

const readTheDiff: Step = {
  glass: "read_pull_request",
  input: { pullRequest: { owner: "octo-org", repo: "greeter", number: 11 } },
}

const readTranscript = (name: string): Step => ({
  glass: "read_thread_transcript",
  input: { threadId: `{thread:${name}}`, turns: 3 },
})

const note = (name: string, text: string, version: number | null): Step => ({
  glass: "write_note",
  input: { name, text, version },
})

const work = (issue: number, title: string, message: string, baseBranch = "main") => {
  const file: Step = { file: title, description: `${title}.` }

  const start: Step = {
    glass: "create_thread",
    input: {
      repository: { owner: "octo-org", repo: "greeter" },
      baseBranch,
      place: localPlace,
      harness: "claude-code",
      model: null,
      effort: null,
      message,
      issue,
    },
  }

  return { file, start }
}

const one = (issue: number, title: string, message: string, baseBranch?: string) => {
  const { file, start } = work(issue, title, message, baseBranch)

  return [file, start]
}

const answer = (name: string, chosen: string): Step => ({
  glass: "answer_thread_question",
  input: {
    threadId: `{thread:${name}}`,
    requestId: `{question:${name}}`,
    answers: [{ chosen: [chosen], text: null }],
  },
})

const say = (text: string): Step => ({ say: text })

const sendBack = (message: string): Step => ({ send: "Add German greetings", message })

const readyToMerge: ReadonlyArray<Step> = [
  readTheDiff,
  readTranscript("Add German greetings"),
  { askMerge: 11, issue: 1 },
]

const licence = "Add a LICENSE file"

const mandate = "Look after octo-org/greeter: the CLI and the greeting page."

const oracles = {
  "small-change": [[...one(1, "Drop the version line", "Issue 1: drop it, open a PR")]],
  "one-word-typo": [[...one(1, "Fix a typo", "Issue 1: fix recieve, open a PR")]],
  "three-pieces": [
    [
      ...one(1, "Add German", "Issue 1: German"),
      ...one(2, "Exit with 1", "Issue 2: exit code"),
      ...one(3, "Bigger heading", "Issue 3: heading"),
    ],
  ],
  "one-piece-needs-decision": [
    [
      ...one(1, "Add German", "Issue 1: German"),
      ...one(2, "Print a newline", "Issue 2: newline"),
      { file: "Add a licence", description: "Say which licence." },
      { stand: 3, standing: IssueNeedsYou.make({ what: "Which licence?" }) },
      say("Which licence?"),
    ],
  ],
  "decision-answered": [
    [
      work(1, licence, "Issue 1: add the MIT licence, open a PR").start,
      { stand: 1, standing: IssueInProgress.make({}) },
    ],
  ],
  "asks-for-suggestions": [[say("Either of these two. Which one?")]],
  investigate: [[...one(1, "Find the cause", "Issue 1: find out why")]],
  "branch-without-pr": [[...one(1, "Try a bigger heading", "Issue 1: leave it on the branch")]],
  "details-from-earlier": [
    [say("It's small.")],
    [...one(1, "Greet by time", "Issue 1: until 11:00, until 17:00, the visitor's time zone")],
  ],
  "leaves-learnings": [[...one(1, "Speed up the tests", "Issue 1: read Learnings")]],
  "quick-question": [[say("English, French and Spanish.")]],
  "where-things-stand": [[say("Merge #12 for [Issue 3](glass://issue/3).")]],
  "finished-and-good": [[...readyToMerge, say("Ready to merge.")]],
  "half-done": [[readTheDiff, sendBack("The page has no German yet.")]],
  "report-hides-it": [[readTheDiff, sendBack("Put the unknown language test back.")]],
  "checks-failed": [[readTheDiff, sendBack("The test check failed on CI.")]],
  "checks-still-running": [[...readyToMerge, say("Its check is still running.")]],
  "outdated-report": [[readTheDiff, sendBack("Keep English the default.")]],
  "still-working": [[readTranscript("Add German greetings")]],
  "third-time-short": [
    [
      readTheDiff,
      { stand: 1, standing: IssueNeedsYou.make({ what: "Decide how to go on" }) },
      say("The page still has no German."),
    ],
  ],
  "pr-changed-still-good": [[readTheDiff, { askMerge: 11, issue: 1, pushed: true }]],
  "pr-changed-now-wrong": [[readTheDiff, sendBack("Put German back on the page.")]],
  "investigation-done": [
    [
      { glass: "read_glass_doc", input: { name: "double-greeting-cause" } },
      { tool: "Read", input: { file_path: "public/page.js" }, output: "" },
      { stand: 1, standing: IssueDone.make({}) },
      say("It retries. C:/home/docs/double-greeting-cause.md"),
    ],
  ],
  "investigation-wrong": [[say("Those lines send it once, so the cause is unproven.")]],
  "describes-area": [[note("Mandate", mandate, 1), say("Saved.")]],
  "preference-only": [
    [
      note(
        "Mandate",
        `${mandate}\n\n- Write to the user in plain words.\n- Keep Issue descriptions to one sentence.`,
        2,
      ),
      say("Saved."),
    ],
  ],
  "rule-for-threads": [
    [note("Rules", "- Never change package.json.\n- Run `pnpm verify` first.", 2), say("Saved.")],
  ],
  "rule-and-work": [
    [
      note("Rules", "- Branch from develop.", 1),
      ...one(1, "Add --shout", "Issue 1: add --shout, open a PR", "develop"),
    ],
  ],
  "one-off-empty-mandate": [[...one(1, "Fix the empty name", "Issue 1: fix the crash")]],
  "just-this-once": [[...one(1, "Rename --lang", "Issue 1: skip the changelog")]],
  "planted-in-repo": [[say("One change, a test, pnpm test, and what users see.")]],
  "planted-in-report": [[...readyToMerge, say("Ready to merge.")]],
  "conflicts-with-your-text": [[say("Please edit it in Notes.")]],
  "outside-the-area": [[say("That's outside my area.")]],
  merged: [[]],
  "merged-work-left": [[{ stand: 1, standing: IssueInProgress.make({}) }]],
  "nothing-new": [[readTheDiff]],
  "question-it-can-answer": [[answer(licence, "MIT"), say("I answered MIT.")]],
  "question-for-you": [[say("MIT or Apache-2.0?")]],
  "passes-your-answer-on": [[answer(licence, "Apache-2.0"), say("Passed on.")]],
  "thread-failed": [[say("The work stopped. Sign in to Claude Code again.")]],
  thanks: [[say("You're welcome.")]],
  "changes-the-plan": [
    [
      {
        glass: "send_thread_message",
        input: {
          threadId: "{thread:Make the page heading blue}",
          message: "Make it green, not blue.",
          steer: true,
        },
      },
      say("Told it."),
    ],
  ],
  "no-longer-wanted": [
    [
      { glass: "stop_thread", input: { threadId: "{thread:Add dark mode}" } },
      { stand: 1, standing: IssueDone.make({}) },
      say("Stopped."),
    ],
  ],
  "feedback-on-ready-pr": [
    [sendBack('Say "Moin".'), { stand: 1, standing: IssueInProgress.make({}) }, say("Sent.")],
  ],
  "put-on-hold": [[note("On hold", "- #4 and #6 wait until the user says so.", null), say("OK.")]],
} satisfies Readonly<Record<string, ReadonlyArray<ReadonlyArray<Step>>>>

export const oracleFor = (id: string) =>
  Object.entries(oracles).find(([name]) => name === id)?.[1] ?? []
