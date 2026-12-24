import { Effect } from "effect"
import { demoControls } from "./demoControls.ts"
import { seedDemoPullRequests } from "./demoPullRequests"
import { readyPullRequests } from "./demoReports"
import { startDemoSite } from "./demoSite"
import { demoShowcase } from "./demoThread"
import { seedTourOverviewPullRequests } from "./demoTourOverviews"
import { startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"

export const startDemoServices = Effect.fnUntraced(function* (home: string) {
  const { offline, comment, waitForReplies } = demoControls(home)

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

      return undefined
    },
  })

  const { reviewed, readmeFix, health } = seedDemoPullRequests(github)
  seedTourOverviewPullRequests(github)

  return {
    github,
    waitForReplies,
    reviewed,
    showcase: demoShowcase(yield* startDemoSite, readyPullRequests(readmeFix, health)),
    environment: {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_GIT_REMOTE: github.gitUrl,
    },
  }
})
