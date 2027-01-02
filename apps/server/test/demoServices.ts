import { Effect } from "effect"
import { demoControls } from "./demoControls.ts"
import { pushRateLimitFix, seedDemoPullRequests } from "./demoPullRequests"
import { readyPullRequests } from "./demoReadyPullRequests"
import { demoShowcase } from "./demoThread"
import { seedTourOverviewPullRequests } from "./demoTourOverviews"
import { startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"

export const startDemoServices = Effect.fnUntraced(function* (home: string) {
  const { offline, comment, push, waitForReplies } = demoControls(home)

  const github = yield* startFakeGitHub({
    git: true,
    beforeRequest: ({ method, path, graphql }, service) => {
      const down = offline.active()
      const operation = graphql ? ` ${graphql.operationName}` : ""
      console.log(`${method} ${path}${operation} -> ${down ? "down" : "ok"}`)

      if (down) return "disconnect"

      if (graphql && comment.take()) {
        const pr = service.pullRequest(reviewed)

        const added = pr.addComment({
          author: "monalisa",
          bodyHtml: "<p>Can we include the retry delay in the rate limit response?</p>",
        })

        console.log(`Added external comment ${added.id} on ${pr.owner}/${pr.repo}#${pr.number}`)
      }

      if (graphql && push.take()) {
        const pr = service.pullRequest(reviewed)
        pushRateLimitFix(pr)
        console.log(`Rebased and pushed ${pr.owner}/${pr.repo}#${pr.number} to ${pr.head.sha}`)
      }

      return undefined
    },
  })

  const { reviewed, readmeFix, health } = seedDemoPullRequests(github)
  seedTourOverviewPullRequests(github)

  return {
    github,
    waitForReplies,
    reviewed,
    showcase: demoShowcase(readyPullRequests(readmeFix, health)),
    environment: {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_GIT_REMOTE: github.gitUrl,
    },
  }
})
