import { listValues, Merge, type MergeAction, PullRequestRef, type Thread } from "@glass/contracts"
import { Effect } from "effect"
import { type FakePullRequest, type FakePullRequestSeed, VIEWER } from "./fakePullRequest"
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
  author: VIEWER.login,
  headBranch,
  base: { sha: "b0", files: {} },
  head: { sha: `h${number}`, files: {} },
})

type Fixture = Effect.Success<typeof threadsFixture>

export const pressMerge = Effect.fnUntraced(function* (
  client: Pick<Fixture["client"], "LoadPullRequest" | "MergePullRequest">,
  pr: FakePullRequest,
  action: MergeAction = Merge.make({ method: "merge" }),
) {
  const { pullRequest, revision } = yield* client.LoadPullRequest({
    pullRequest: new PullRequestRef(pr),
  })

  yield* client.MergePullRequest({ pullRequestId: pullRequest.id, revision, action })
})

const gateOf = (number: number) => `open-${number}`

export const openPullRequest = Effect.fnUntraced(function* (
  f: Fixture,
  thread: Thread,
  number: number,
  seed: Partial<FakePullRequestSeed> = {},
) {
  const gate = gateOf(number)
  yield* f.transcript(thread.id, holding)

  const pullRequest = f.github.seedPullRequest({
    ...greeterPullRequest(number, thread.branch!),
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
