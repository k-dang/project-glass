import { Effect } from "effect"
import { demoControls } from "./demoControls.ts"
import { seedDemoPullRequests } from "./demoPullRequests"
import { mergeAsks } from "./demoReports"
import { startDemoSite } from "./demoSite"
import { demoShowcase } from "./demoThread"
import { seedTourOverviewPullRequests } from "./demoTourOverviews"
import { startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"

export const startDemoServices = Effect.fnUntraced(function* (home: string) {
  const { offline, waitForReplies } = demoControls(home)

  const github = yield* startFakeGitHub({
    git: true,
    beforeRequest: ({ method, path }) => {
      const down = offline.active()
      console.log(`${method} ${path} -> ${down ? "down" : "ok"}`)

      return down ? "disconnect" : undefined
    },
  })

  const { reviewed, readmeFix, health } = seedDemoPullRequests(github)
  seedTourOverviewPullRequests(github)

  return {
    github,
    waitForReplies,
    reviewed,
    showcase: demoShowcase(yield* startDemoSite, mergeAsks(readmeFix, health)),
    environment: {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_GIT_REMOTE: github.gitUrl,
    },
  }
})
