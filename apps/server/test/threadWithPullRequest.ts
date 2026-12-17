import { listValues, type Thread } from "@glass/contracts"
import { Effect } from "effect"
import type { FakePullRequestSeed } from "./fakePullRequest"
import { gitIn } from "./gitRepositories"
import {
  type callsFrom,
  createdBy,
  forIssue,
  glassCall,
  holding,
  settled,
  threadsFixture,
} from "./threadsFixture"
import { until } from "./until.ts"

export const greeterPullRequest = (number: number, headBranch: string) => ({
  owner: "glass-demo",
  repo: "greeter",
  number,
  headBranch,
  base: { sha: "b0", files: {} },
  head: { sha: `h${number}`, files: {} },
})

type Fixture = Effect.Success<typeof threadsFixture>

const gateOf = (number: number) => `open-${number}`

export const openPullRequest = Effect.fnUntraced(function* (
  f: Fixture,
  thread: Thread,
  number: number,
  seed: Partial<FakePullRequestSeed>,
) {
  const gate = gateOf(number)
  const headBranch = `feature/own-${number}`
  yield* f.transcript(thread.id, holding)
  gitIn(f.worktree(thread.id), "switch", "--quiet", "-c", headBranch)

  const pullRequest = f.github.seedPullRequest({
    ...greeterPullRequest(number, headBranch),
    ...seed,
  })

  yield* f.release(gate)
  yield* f.transcript(thread.id, settled(1))

  yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
    listed.some(({ threadId }) => threadId === thread.id),
  )

  return { thread, pullRequest }
})

export const pullRequestFor = Effect.fnUntraced(function* (
  f: Fixture,
  number: number,
  harness?: Parameters<Fixture["start"]>[1],
  seed: Partial<FakePullRequestSeed> = {},
) {
  return yield* openPullRequest(f, yield* f.start(`hold:${gateOf(number)}`, harness), number, seed)
})

export const issuePullRequestFor = Effect.fnUntraced(function* (
  f: Fixture,
  fromLead: ReturnType<typeof callsFrom>,
  issue: number,
  number: number,
  seed: Partial<FakePullRequestSeed> = {},
) {
  const created = yield* fromLead(
    glassCall("create_thread", forIssue(`hold:${gateOf(number)}`, issue)),
  )

  return yield* openPullRequest(f, createdBy(created), number, seed)
})

export const threadWithPullRequest = Effect.gen(function* () {
  const f = yield* threadsFixture
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

  return { ...f, ...(yield* pullRequestFor(f, 7)) }
})
