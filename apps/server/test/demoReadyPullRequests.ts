import { bash, scriptedThread, threadLink } from "./demoScript"
import { switchToNewBranch } from "./demoWorktrees"
import type { FakePullRequest } from "./fakePullRequest"

export interface ReadyPullRequest {
  readonly thread: ReturnType<typeof scriptedThread>
  readonly reply: string
  readonly pullRequest: FakePullRequest
}

export const readyPullRequests = (
  readmeFix: FakePullRequest,
  health: FakePullRequest,
): ReadonlyArray<ReadyPullRequest> => {
  return [
    {
      pullRequest: readmeFix,
      reply: `The ${threadLink("README fix", "Pick up the README typo fix")} is ready to merge once its reviews are in: [#${readmeFix.number}](${readmeFix.url}). Its first line says Hello now.`,
      thread: pickedUp({
        name: "Pick up the README typo fix",
        message: "Pick up the README typo PR",
        branch: "fix-the-typo-in-the-readme",
        said: "Picked up monalisa's README fix: its first line says Hello, not Helo.",
      }),
    },
    {
      pullRequest: health,
      reply: `The ${threadLink("health check", "Pick up the health check")} is ready to merge once its reviews are in: [#${health.number}](${health.url}). health() answers ok, but nobody tried it behind the load balancer.`,
      thread: pickedUp({
        name: "Pick up the health check",
        message: "Pick up the health check PR",
        branch: "add-a-health-check",
        said: "Picked up the health check PR: src/health.ts answers ok. I haven't tried it behind the load balancer.",
      }),
    },
  ]
}

const pickedUp = ({
  name,
  message,
  branch,
  said,
}: {
  readonly name: string
  readonly message: string
  readonly branch: string
  readonly said: string
}) =>
  scriptedThread({
    name,
    turns: [
      [
        message,
        [
          {
            tools: [
              bash(`git switch -c ${branch}`, {
                prints: `Switched to a new branch '${branch}'\n`,
                changes: (folder) => switchToNewBranch(folder, branch),
              }),
            ],
          },
          { text: said },
        ],
      ],
    ],
  })
