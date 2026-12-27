import { type ReportInput, WRITE_REPORT_TOOL } from "@glass/contracts"
import { bash, glassTool, scriptedThread } from "./demoScript"
import type { FakePullRequest } from "./fakePullRequest"

const commit = (message: string) =>
  `git -c user.name="Demo agent" -c user.email=agent@glass.invalid commit -qm "${message}"`

const report = (input: ReportInput) => glassTool(WRITE_REPORT_TOOL, input)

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
              changed: "The repository has a CHANGELOG.md, with the README fix in it.",
              details: ["New entries go at the end of the list.", "Each entry is one line."],
              missing: "The entry doesn't say what the fix changed.",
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

export interface ReadyPullRequest {
  readonly issue: number
  readonly thread: ReturnType<typeof scriptedThread>
  readonly heard: string
  readonly pullRequest: FakePullRequest
  readonly reply: string
}

export const readyPullRequests = (
  readmeFix: FakePullRequest,
  health: FakePullRequest,
): ReadonlyArray<ReadyPullRequest> => {
  const readme = "Picked up monalisa's README fix: its first line says Hello, not Helo."
  const check = "Picked up the health check PR: src/health.ts answers ok."

  return [
    {
      issue: 2,
      pullRequest: readmeFix,
      heard: readme,
      reply: `The [README fix](glass://issue/2) is ready to merge once its reviews are in: [#${readmeFix.number}](${readmeFix.url}). Its Report checked that the first line says Hello.`,
      thread: pickedUp({
        name: "Pick up the README typo fix",
        message: "Pick up the README typo PR",
        branch: "fix-the-typo-in-the-readme",
        report: {
          changed: readme,
          checked: [
            {
              claim: "The README's first line says Hello.",
              how: "Read the README change in the PR's diff.",
            },
          ],
          unchecked: [],
        },
      }),
    },
    {
      issue: 5,
      pullRequest: health,
      heard: check,
      reply: `The [health check](glass://issue/5) is ready to merge once its reviews are in: [#${health.number}](${health.url}). Its Report says health() answers ok, but nobody tried it behind the load balancer.`,
      thread: pickedUp({
        name: "Pick up the health check",
        message: "Pick up the health check PR",
        branch: "add-a-health-check",
        report: {
          changed: check,
          checked: [{ claim: "health() returns ok.", how: "Read src/health.ts in the PR's diff." }],
          unchecked: [
            {
              claim: "The load balancer reaches /health.",
              why: "Nothing here runs behind the load balancer.",
            },
          ],
        },
      }),
    },
  ]
}

const pickedUp = ({
  name,
  message,
  branch,
  report: input,
}: {
  readonly name: string
  readonly message: string
  readonly branch: string
  readonly report: ReportInput
}) =>
  scriptedThread({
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
  })
