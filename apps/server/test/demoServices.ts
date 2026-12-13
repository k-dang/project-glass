import { Effect } from "effect"
import { seedDemoPullRequests } from "./demoPullRequests"
import { mergeAsks } from "./demoReports"
import { startDemoSite } from "./demoSite"
import { demoShowcase } from "./demoThread"
import { seedTourOverviewPullRequests } from "./demoTourOverviews"
import { startFakeGitHub } from "./fakeGitHub"
import { VIEWER } from "./fakePullRequest"

export const startDemoServices = Effect.gen(function* () {
  const github = yield* startFakeGitHub({ git: true })
  const { reviewed, readmeFix, health } = seedDemoPullRequests(github)
  seedTourOverviewPullRequests(github)

  return {
    github,
    reviewed,
    showcase: demoShowcase(yield* startDemoSite, mergeAsks(readmeFix, health)),
    environment: {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_GIT_REMOTE: github.gitUrl,
    },
  }
})
