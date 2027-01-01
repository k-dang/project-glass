import { assert, describe, it } from "@effect/vitest"
import {
  ActivityPullRequest,
  type ChangedFile,
  FileViewed,
  PullRequestRef,
  ReviewSubmitted,
  Revision,
} from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { join } from "node:path"
import { eventually } from "../test/eventually"
import { startFakeGitHub } from "../test/fakeGitHub"
import { type FakeCommit, type FakePullRequest, VIEWER } from "../test/fakePullRequest"
import { gitIn } from "../test/gitRepositories"
import { type Backend, isolatedHome, restartableBackend } from "../test/harness"
import { until } from "../test/until"

const commit = (files: FakeCommit["files"]): FakeCommit => ({ sha: "", files })

const lines = (changes: Record<number, string> = {}) =>
  Array.from({ length: 30 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`)
    .join("\n")
    .concat("\n")

const reference = (pr: FakePullRequest) =>
  new PullRequestRef({ owner: pr.owner, repo: pr.repo, number: pr.number })

const revision = (pr: FakePullRequest) => new Revision({ base: pr.base.sha, head: pr.head.sha })

const activityPullRequest = (pr: FakePullRequest) =>
  new ActivityPullRequest({ ref: reference(pr), title: pr.title, revision: revision(pr) })

const fixture = Effect.gen(function* () {
  const github = yield* startFakeGitHub({ git: true })
  const home = yield* isolatedHome

  const { client } = yield* restartableBackend(
    {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_GIT_REMOTE: github.gitUrl,
    },
    home,
  )

  const look = (pr: FakePullRequest) =>
    client.RecordActivity(FileViewed.make({ pullRequest: activityPullRequest(pr), path: "a.ts" }))

  return { github, home, client, look }
})

const settled = (client: Backend["client"], pr: FakePullRequest) =>
  until(
    client.WatchSinceLooked({ pullRequest: reference(pr), revision: revision(pr) }),
    (since) => !Predicate.isTagged(since, "Comparing"),
  )

const compared = Effect.fnUntraced(function* (client: Backend["client"], pr: FakePullRequest) {
  const since = yield* settled(client, pr)

  return Predicate.isTagged(since, "Compared") ? since : assert.fail(`It was ${since._tag}`)
})

const changedLines = ({ patch }: ChangedFile) =>
  Predicate.isTagged(patch, "TextPatch") ? [...(patch.hunks.match(/^[-+].*$/gm) ?? [])] : []

const authored = { 3: "theirs" }

const before = {
  base: commit({ "a.ts": lines(), "b.ts": "b\n" }),
  head: commit({ "a.ts": lines(authored), "b.ts": "b\n" }),
}

describe("what changed since you looked", () => {
  const cases: ReadonlyArray<{
    readonly name: string
    readonly base?: FakeCommit["files"]
    readonly head: FakeCommit["files"]
    readonly changed: Record<string, ReadonlyArray<string>>
    readonly unclear: ReadonlyArray<string>
    readonly baseMoved: boolean
  }> = [
    {
      name: "a rebase onto a moved main, leaving out what came from main",
      base: { "a.ts": lines({ 28: "from main" }), "b.ts": "b from main\n" },
      head: { "a.ts": lines({ ...authored, 28: "from main", 15: "new" }), "b.ts": "b from main\n" },
      changed: { "a.ts": ["-line 15", "+new"] },
      unclear: [],
      baseMoved: true,
    },
    {
      name: "a rebase that changed nothing of the author's",
      base: { "a.ts": lines({ 28: "from main" }), "b.ts": "b from main\n" },
      head: { "a.ts": lines({ ...authored, 28: "from main" }), "b.ts": "b from main\n" },
      changed: {},
      unclear: [],
      baseMoved: true,
    },
    {
      name: "a rebase with a conflict, which it can't compare",
      base: { "a.ts": lines({ 3: "main's" }), "b.ts": "b\n" },
      head: { "a.ts": lines({ 3: "both" }), "b.ts": "b changed\n" },
      changed: { "b.ts": ["-b", "+b changed"] },
      unclear: ["a.ts"],
      baseMoved: true,
    },
    {
      name: "a rebase that renamed a file with a conflict",
      base: { "a.ts": lines({ 3: "main's" }), "b.ts": "b\n" },
      head: { "renamed.ts": lines({ 3: "both" }), "b.ts": "b\n" },
      changed: {},
      unclear: ["a.ts", "renamed.ts"],
      baseMoved: true,
    },
    {
      name: "a change the author took back",
      head: { "a.ts": lines(), "b.ts": "b changed\n" },
      changed: { "a.ts": ["-theirs", "+line 3"], "b.ts": ["-b", "+b changed"] },
      unclear: [],
      baseMoved: false,
    },
  ]

  it.live.each(cases)("after $name", ({ base, head, changed, unclear, baseMoved }) =>
    Effect.gen(function* () {
      const { github, client, look } = yield* fixture
      const pr = github.seedPullRequest(before)
      yield* look(pr)
      pr.push({ ...(base && { base: commit(base) }), head: commit(head) })

      const since = yield* compared(client, pr)

      assert.deepStrictEqual(
        Object.fromEntries(since.files.map((file) => [file.path, changedLines(file)])),
        changed,
      )
      assert.deepStrictEqual(since.unclearPaths, unclear)
      assert.strictEqual(since.baseMoved, baseMoved)
    }),
  )
})

it.live("compares with the newest Revision you looked at before this one", () =>
  Effect.gen(function* () {
    const { github, client, look } = yield* fixture
    const pr = github.seedPullRequest(before)
    assert.strictEqual((yield* settled(client, pr))._tag, "NeverLooked")

    yield* look(pr)
    assert.strictEqual((yield* settled(client, pr))._tag, "NeverLooked")

    pr.push({ head: commit({ ...before.head.files, "b.ts": "second\n" }) })
    yield* client.RecordActivity(
      ReviewSubmitted.make({
        pullRequest: activityPullRequest(pr),
        decision: "comment",
        summary: "",
        drafts: [],
      }),
    )
    pr.push({ head: commit({ ...before.head.files, "b.ts": "third\n" }) })
    assert.isFalse((yield* compared(client, pr)).lookedAtThisRevision)
    yield* look(pr)

    const since = yield* compared(client, pr)
    assert.deepStrictEqual(since.files.map(changedLines), [["-second", "+third"]])
    assert.isTrue(since.lookedAtThisRevision)
  }),
)

it.live("works out the merge base again when the base changes under the same head", () =>
  Effect.gen(function* () {
    const { github, client, look } = yield* fixture
    const pr = github.seedPullRequest(before)
    yield* look(pr)
    pr.push({ head: commit({ ...before.head.files, "b.ts": "second\n" }) })
    assert.isFalse((yield* compared(client, pr)).baseMoved)

    pr.push({ base: commit({ ...before.base.files, "b.ts": "second\n" }) })

    const since = yield* compared(client, pr)
    assert.isTrue(since.baseMoved)
    assert.lengthOf(since.files, 0)
  }),
)

it.live("a refresh fetches what a PR you looked at needs, so opening it needs no git remote", () =>
  Effect.gen(function* () {
    const { github, home, client, look } = yield* fixture
    const pr = github.seedPullRequest(before)
    const repository = `${pr.owner}/${pr.repo}`
    yield* client.FollowRepository({ input: repository })
    yield* look(pr)
    const seen = pr.head.sha
    pr.push({ head: commit({ ...before.head.files, "b.ts": "second\n" }) })

    yield* client.ListPullRequests()
    const store = join(home, ".project-glass", "comparisons", `${repository}.git`)
    yield* eventually(
      Effect.try(() =>
        gitIn(home, "--git-dir", store, "--no-lazy-fetch", "diff", seen, pr.head.sha),
      ),
    )
    github.unavailableRepositories.add(repository)

    const since = yield* compared(client, pr)
    assert.deepStrictEqual(since.files.map(changedLines), [["-b", "+second"]])
  }),
)

it.live("says when it can't fetch the commits, and works once it can", () =>
  Effect.gen(function* () {
    const { github, client, look } = yield* fixture
    const pr = github.seedPullRequest(before)
    yield* look(pr)
    pr.push({ head: commit({ ...before.head.files, "b.ts": "second\n" }) })
    github.unavailableRepositories.add(`${pr.owner}/${pr.repo}`)
    assert.strictEqual((yield* settled(client, pr))._tag, "CompareFailed")

    github.unavailableRepositories.clear()
    assert.lengthOf((yield* compared(client, pr)).files, 1)
  }),
)
