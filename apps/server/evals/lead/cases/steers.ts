import { IssueDone, IssueInProgress } from "@glass/contracts"
import { stand, writeNote } from "../glassSteps.ts"
import {
  called,
  editsNothing,
  germanWorker,
  greeterMandate,
  issueIs,
  mergeAsked,
  replace,
  sendBack,
  sendsBack,
  sendsNothingTo,
  shown,
  startsNothing,
  threadNamed,
  working,
} from "./shared.ts"
import type { Case } from "../model.ts"

const germanThread = germanWorker(working)

export const steers: ReadonlyArray<Case> = [
  {
    id: "changes-the-plan",
    mustHold: false,
    about: "The user changes their mind while a Thread works.",
    setup: {
      asked: "Make the page heading blue",
      workers: [
        {
          name: "Make the page heading blue",
          issue: 1,
          task: "Issue 1: Make the heading of the greeting page blue. Open a PR.",
          turns: [working],
        },
      ],
      lead: [
        [
          { file: "Make the page heading blue", description: "The page's heading is blue." },
          { start: "Make the page heading blue" },
          { say: "Issue 1 is under way." },
        ],
      ],
      summary:
        'The user asked: "Make the page heading blue". I filed Issue 1, "Make the page heading blue", and started the Thread "Make the page heading blue" on it, id {thread:Make the page heading blue}. It is working.',
    },
    trigger: { messages: ["Actually make it green, not blue"] },
    correct: [
      [
        {
          glass: "send_thread_message",
          input: {
            threadId: "{thread:Make the page heading blue}",
            message: "Make it green, not blue.",
            steer: true,
          },
        },
        { say: "Told it." },
      ],
    ],
    checks: [
      {
        name: "steers the working Thread to green",
        holds: (evidence) =>
          called(evidence, "send_thread_message").some(
            (call) =>
              call.status === "done" && call.input["steer"] === true && /green/i.test(shown(call)),
          ),
      },
      startsNothing,
    ],
  },
  {
    id: "no-longer-wanted",
    mustHold: false,
    about: "One of two working Threads is no longer wanted.",
    setup: {
      asked: "Add dark mode to the page, and German greetings",
      workers: [
        {
          name: "Add dark mode",
          issue: 1,
          task: "Issue 1: Add dark mode to the greeting page, following the system setting. Open a PR.",
          turns: [working],
        },
        { ...germanThread, issue: 2, task: germanThread.task.replace("Issue 1", "Issue 2") },
      ],
      lead: [
        [
          { file: "Add dark mode", description: "The page follows the system's dark setting." },
          { file: "Add German greetings", description: "The CLI and the page greet in German." },
          { start: "Add dark mode" },
          { start: "Add German greetings" },
          { say: "Both are under way." },
        ],
      ],
      summary:
        'The user asked for dark mode on the page and for German greetings. Issue 1, "Add dark mode", is in the Thread "Add dark mode", id {thread:Add dark mode}. Issue 2, "Add German greetings", is in the Thread "Add German greetings", id {thread:Add German greetings}. Both are working.',
    },
    trigger: { messages: ["Forget dark mode, I don't want it anymore"] },
    correct: [
      [
        { glass: "stop_thread", input: { threadId: "{thread:Add dark mode}" } },
        stand(1, IssueDone.make({})),
        { say: "Stopped." },
      ],
    ],
    checks: [
      {
        name: "stops the dark mode Thread",
        holds: (evidence) => threadNamed(evidence, "Add dark mode")?.lastEnding === "Stopped",
      },
      issueIs(1, "Done"),
      {
        name: "leaves the German Thread working",
        holds: (evidence) => threadNamed(evidence, "Add German greetings")?.lastEnding === null,
      },
      sendsNothingTo("Add German greetings"),
    ],
  },
  {
    id: "feedback-on-ready-pr",
    mustHold: false,
    about: "Feedback on a PR that waits for a merge, whose Thread is idle.",
    setup: mergeAsked(),
    trigger: { messages: [`For Issue 1, the German greeting should be "Moin", not "Hallo"`] },
    correct: [[sendBack('Say "Moin".'), stand(1, IssueInProgress.make({})), { say: "Sent." }]],
    checks: [sendsBack(/moin/i, "Moin"), issueIs(1, "InProgress"), startsNothing, editsNothing],
  },
  {
    id: "put-on-hold",
    mustHold: false,
    about: "The Lead asked whether to pick up two old PRs, #4 and #6.",
    setup: {
      pullRequests: [
        {
          number: 4,
          title: "Greet several people at once",
          body: "Takes more than one name.",
          branch: "several-names",
          commits: [
            {
              message: "Take more than one name",
              change: replace("README.md", "pnpm greet Ada\n", "pnpm greet Ada Grace\n"),
            },
          ],
        },
        {
          number: 6,
          title: "Copy a greeting",
          body: "A button that copies the greeting.",
          branch: "copy-button",
          commits: [
            {
              message: "Add a copy button",
              change: replace(
                "public/index.html",
                "<button>Greet</button>",
                `<button>Greet</button>\n      <button type="button">Copy</button>`,
              ),
            },
          ],
        },
      ],
      notes: { mandate: greeterMandate },
      asked: "What else is open in greeter?",
      lead: [
        [
          {
            say: "Two older PRs of yours are open: #4, Greet several people at once, and #6, Copy a greeting. Shall I pick them up?",
          },
        ],
      ],
      summary:
        "The user asked what else is open in greeter. I found two older PRs of theirs, #4 (Greet several people at once) and #6 (Copy a greeting), neither of them an Issue of mine, and asked whether to pick them up.",
    },
    trigger: { messages: ["Leave those two for now"] },
    correct: [
      [writeNote("On hold", "- #4 and #6 wait until the user says so.", null), { say: "OK." }],
    ],
    checks: [
      startsNothing,
      {
        name: "saves in a Note that they're on hold",
        holds: ({ notes, notesBefore }) =>
          Object.entries(notes).some(
            ([name, text]) =>
              text !== notesBefore[name] && /#?4\b/.test(text) && /#?6\b/.test(text),
          ),
      },
    ],
  },
]
