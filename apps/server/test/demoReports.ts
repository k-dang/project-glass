import {
  IssueNeedsYou,
  PullRequestRef,
  type ReportInput,
  Revision,
  WRITE_REPORT_TOOL,
} from "@glass/contracts"
import { bash, glassTool, lines, scriptedThread, write } from "./demoScript"
import { pushHealthCheckFollowUp } from "./demoPullRequests"
import type { FakePullRequest } from "./fakePullRequest"

const commit = (message: string) =>
  `git -c user.name="Demo agent" -c user.email=agent@glass.invalid commit -qm "${message}"`

const report = (input: ReportInput) => glassTool(WRITE_REPORT_TOOL, input)

export const onboardingNoteThread = scriptedThread({
  name: "Write an onboarding note",
  turns: [
    [
      "Write a short note for whoever picks this repository up next.",
      [
        {
          thinking: "A few lines on where things are is enough.",
          tools: [
            write(
              "NOTES.md",
              lines(
                "# Notes for the next person",
                "",
                "- The greeting is built in greet.ts; everything else calls it.",
                "- Run the tests with `npm test` before you open a PR.",
                "- monalisa reviews README changes.",
                "",
              ),
            ),
          ],
        },
        {
          tools: [
            report({
              changed:
                "Added NOTES.md with where the greeting is built, how to run the tests, and who reviews README changes.",
              checked: [
                {
                  claim: "NOTES.md holds the three points and nothing else.",
                  how: "Read the file back after writing it.",
                },
              ],
              unchecked: [],
            }),
          ],
        },
        { text: "Wrote NOTES.md, and a Report of it." },
      ],
    ],
  ],
})

const screenshot = (page: string, path: string) => bash(`curl -sfo ${path} ${page}screenshot.png`)

export const greetingHeadingThread = (site: string) =>
  scriptedThread({
    name: "Fix the greeting heading",
    turns: [
      [
        `The greeter page's heading says Helo. Fix it, and show me the page before and after: main is served at ${site}/main/ and your branch at ${site}/fix-the-greeting-heading/. Each page serves a screenshot of itself at screenshot.png.`,
        [
          {
            thinking: "I'll take a picture of the page on main first.",
            tools: [screenshot(`${site}/main/`, ".glass/before.png")],
          },
          {
            tools: [
              bash(
                [
                  "git switch -c fix-the-greeting-heading",
                  "mkdir -p site",
                  "printf '<h1>Hello, world</h1>\\n' > site/index.html",
                  "git add site",
                  commit("Say Hello on the greeter page"),
                ].join(" && "),
              ),
            ],
          },
          { tools: [screenshot(`${site}/fix-the-greeting-heading/`, ".glass/after.png")] },
          {
            tools: [
              report({
                changed: "The greeter page's heading says Hello, world instead of Helo, world.",
                checked: [
                  {
                    claim: "The heading reads Hello, world on my branch.",
                    how: "Took a screenshot of the page on main and on my branch.",
                    before: ".glass/before.png",
                    after: ".glass/after.png",
                  },
                ],
                unchecked: [
                  {
                    claim: "The heading fits on one line in a narrow window.",
                    why: "I only looked at the screenshot's width.",
                  },
                  {
                    claim: "The page's title in the tab still says Greeter.",
                    why: "I looked at the page, not the tab.",
                  },
                ],
              }),
            ],
          },
          { text: "The heading says Hello now. My Report says how I checked it." },
        ],
      ],
    ],
  })

export const changelogThread = scriptedThread({
  name: "Start a changelog",
  turns: [
    [
      "Start a CHANGELOG with the README fix in it.",
      [
        {
          tools: [
            bash(
              [
                "git switch -c start-a-changelog",
                "printf '# Changelog\\n\\n- Fix the README greeting.\\n' > CHANGELOG.md",
                "git add CHANGELOG.md",
                commit("Start a changelog"),
              ].join(" && "),
            ),
          ],
        },
        {
          tools: [
            report({
              changed: "Added CHANGELOG.md with one entry, for the README fix.",
              checked: [
                {
                  claim: "CHANGELOG.md lists the README fix.",
                  how: "Read the committed file with git show HEAD:CHANGELOG.md.",
                },
              ],
              unchecked: [
                {
                  claim: "The release steps pick up CHANGELOG.md.",
                  why: "Nothing cuts a release yet.",
                },
              ],
            }),
          ],
        },
        {
          thinking: "The entry should say what the fix changed.",
          tools: [
            bash(
              [
                "printf '# Changelog\\n\\n- Fix the README greeting: Hello, not Helo.\\n' > CHANGELOG.md",
                "git add CHANGELOG.md",
                commit("Say what the README fix changed"),
              ].join(" && "),
            ),
          ],
        },
        { text: "Started CHANGELOG.md, then said what the fix changed in a second commit." },
      ],
    ],
  ],
})

export interface MergeAsk {
  readonly issue: number
  readonly thread: ReturnType<typeof scriptedThread>
  readonly heard: string
  readonly standing: typeof IssueNeedsYou.Type
  readonly reply: string
  readonly movesAfter?: () => Revision
  readonly afterReview?: () => typeof IssueNeedsYou.Type
}

const revisionOf = (pr: FakePullRequest) => new Revision({ base: pr.base.sha, head: pr.head.sha })

const mergeStanding = (pr: FakePullRequest) =>
  IssueNeedsYou.make({
    what: `merge #${pr.number}`,
    merge: {
      pullRequest: new PullRequestRef({ owner: pr.owner, repo: pr.repo, number: pr.number }),
      revision: revisionOf(pr),
    },
  })

const pickedUp = ({
  name,
  message,
  branch,
  report: input,
  pr,
  issue,
  reply,
}: {
  readonly name: string
  readonly message: string
  readonly branch: string
  readonly report: ReportInput
  readonly pr: FakePullRequest
  readonly issue: number
  readonly reply: string
}): MergeAsk => ({
  issue,
  thread: scriptedThread({
    name,
    turns: [
      [
        message,
        [
          { tools: [bash(`git switch -c ${branch}`)] },
          { tools: [report(input)] },
          { text: "Picked it up and wrote my Report." },
        ],
      ],
    ],
  }),
  heard: input.changed,
  standing: mergeStanding(pr),
  reply,
})

export const README_ISSUE = 2

export const HEALTH_CHECK_ISSUE = 5

export const mergeAsks = (
  readmeFix: FakePullRequest,
  health: FakePullRequest,
): ReadonlyArray<MergeAsk> => [
  pickedUp({
    name: "Pick up the README typo fix",
    message: "Pick up the README typo PR",
    branch: "fix-the-typo-in-the-readme",
    report: {
      changed: "Picked up monalisa's README fix: its first line says Hello, not Helo.",
      checked: [
        {
          claim: "The README's first line says Hello.",
          how: "Read the README change in the PR's diff.",
        },
      ],
      unchecked: [
        {
          claim: "The README renders the same on GitHub.",
          why: "I read the Markdown, not the rendered page.",
        },
      ],
    },
    pr: readmeFix,
    issue: README_ISSUE,
    reply: `The README fix's Report checked that the first line says Hello and left GitHub's rendering unchecked, which a one-word fix doesn't need. Asked you to merge #${readmeFix.number}.`,
  }),
  {
    ...pickedUp({
      name: "Pick up the health check",
      message: "Pick up the health check PR",
      branch: "add-a-health-check",
      report: {
        changed: "Picked up the health check PR: src/health.ts answers ok.",
        checked: [{ claim: "health() returns ok.", how: "Read src/health.ts in the PR's diff." }],
        unchecked: [
          {
            claim: "The load balancer reaches /health.",
            why: "Nothing here runs behind the load balancer.",
          },
        ],
      },
      pr: health,
      issue: HEALTH_CHECK_ISSUE,
      reply: `The health check's Report says health() answers ok. Asked you to merge #${health.number}.`,
    }),
    movesAfter: () => {
      pushHealthCheckFollowUp(health)

      return revisionOf(health)
    },
    afterReview: () => mergeStanding(health),
  },
]
