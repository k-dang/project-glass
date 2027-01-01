import { afterEach, assert, describe, it } from "@effect/vitest"
import {
  FollowedRepository,
  GitHubUnavailable,
  type LatestPullRequestListings,
  PullRequestList,
  type PullRequestListings,
  PullRequestRef,
  PullRequestSummary,
  type RepositoryListing,
  RepositoryPullRequests,
  RepositoryUnavailable,
} from "@glass/contracts"
import {
  Clock,
  DateTime,
  Deferred,
  Effect,
  Equal,
  Layer,
  Predicate,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { gateDeadline } from "../test/deadlines"
import { type FakeGitHub, startFakeGitHub } from "../test/fakeGitHub"
import type { FakePullRequest } from "../test/fakePullRequest"
import { VIEWER } from "../test/fakePullRequest"
import {
  isolatedHome,
  openPullRequest,
  restartableBackend,
  startBackend,
  startSignedInBackend,
} from "../test/harness"
import { holding, threadsFixture } from "../test/threadsFixture"
import { greeterPullRequest } from "../test/threadWithPullRequest"
import { until } from "../test/until"
import { ActivityLog } from "./ActivityLog"
import { FollowedRepositories } from "./FollowedRepositories"
import { GitHubClient } from "./github/GitHubClient"
import { PullRequestLists } from "./PullRequestLists"
import { type Mirror, type MirroredPullRequest, PullRequestMirror } from "./PullRequestMirror"
import { Threads } from "./Threads"
import { TrackedRepositories } from "./TrackedRepositories"

const base = { sha: "b0", files: {} }

const head = { sha: "h1", files: {} }

const summary = (pr: FakePullRequest, checks: PullRequestSummary["checks"]) =>
  new PullRequestSummary({
    ref: new PullRequestRef({ owner: pr.owner, repo: pr.repo, number: pr.number }),
    url: pr.url,
    title: pr.title,
    author: pr.author ?? "ghost",
    isDraft: pr.isDraft,
    checks,
    updatedAt: DateTime.makeUnsafe(pr.updatedAt),
  })

type Client = Effect.Success<typeof startSignedInBackend>["client"]

const listOf = (listings: PullRequestListings, list: PullRequestList) =>
  listings.reviewingProblem === null
    ? listings[list]
    : assert.fail(`Touched PRs were unreadable: ${listings.reviewingProblem.message}`)

const listed = Effect.fnUntraced(function* (client: Client, list: PullRequestList) {
  const repositories = listOf(yield* client.ListPullRequests(), list)

  return repositories.map((listing) =>
    Predicate.isTagged(listing, "RepositoryUnavailable")
      ? assert.fail(`${listing.repository.repo} was unavailable: ${listing.error.message}`)
      : listing,
  )
})

const numbers = (repositories: ReadonlyArray<RepositoryListing>) =>
  repositories.map((listing) => ({
    repository: `${listing.repository.owner}/${listing.repository.repo}`,
    ...(Predicate.isTagged(listing, "RepositoryUnavailable") && { unavailable: true }),
    numbers: listing.pullRequests.map((pr) => pr.ref.number),
  }))

const membership = Effect.fnUntraced(function* (
  client: Client,
  prs: Readonly<Record<string, FakePullRequest>>,
) {
  const listings = yield* client.ListPullRequests()

  const urls = (list: PullRequestList) =>
    new Set(listOf(listings, list).flatMap((listing) => listing.pullRequests.map((pr) => pr.url)))

  const byList = PullRequestList.literals.map((list) => [list, urls(list)] as const)

  return Object.fromEntries(
    Object.entries(prs).map(([name, pr]) => [
      name,
      byList.flatMap(([list, members]) => (members.has(pr.url) ? [list] : [])),
    ]),
  )
})

const firstUpdate = (client: Client) => until(client.WatchPullRequests())

const listingsIn = (update: LatestPullRequestListings) =>
  Predicate.isTagged(update, "Listed") ? update.listings : undefined

const requestedNumbers = (update: LatestPullRequestListings) =>
  (listingsIn(update)?.["needs-review"] ?? []).flatMap((listing) =>
    listing.pullRequests.map((pr) => pr.ref.number),
  )

const follow = Effect.fnUntraced(function* (client: Client, input: string) {
  yield* client.FollowRepository({ input })
  yield* until(
    client.WatchPullRequests(),
    (update) =>
      (listingsIn(update)?.["my-prs"] ?? []).some(
        ({ repository }) => `${repository.owner}/${repository.repo}` === input,
      ),
    `${input} listed in my-prs`,
  )
})

const latestOf = Effect.fnUntraced(function* <A, E>(watch: Stream.Stream<A, E>) {
  const updates = yield* Queue.unbounded<A>()
  yield* watch.pipe(
    Stream.runForEach((update) => Queue.offer(updates, update)),
    Effect.forkScoped,
  )

  return Effect.fnUntraced(function* (arrived: (update: A) => boolean) {
    for (;;) {
      const update = yield* Queue.take(updates)

      if (arrived(update)) return update
    }
  })
})

const watching = (client: Client) => latestOf(client.WatchPullRequests())

const operations = (github: FakeGitHub) =>
  github.graphQLRequests.map((request) => request.operationName)

const drafts = {
  drafts: [{ path: "README.md", line: 1, side: "RIGHT" as const, diffHunk: "", body: "Hmm" }],
}

const approved = (pr: FakePullRequest) => {
  pr.addReview({ author: VIEWER.login, state: "APPROVED" })

  return pr
}

const minute = (minutes: number) => new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString()

const startWithTeamsFailing = Effect.gen(function* () {
  const teams = { failing: true }

  const github = yield* startFakeGitHub({
    beforeRequest: ({ path }) => (teams.failing && path === "/user/teams" ? 503 : undefined),
  })

  const { client } = yield* startBackend({
    GH_TOKEN: VIEWER.token,
    GLASS_GITHUB_API_URL: github.url,
  })

  return { client, teams }
})

afterEach(() => {
  vi.useRealTimers()
})

describe("Needs review", () => {
  it.live(
    "lists open PRs awaiting the user's or their team's review in followed repositories",
    () =>
      Effect.gen(function* () {
        const { github, client } = yield* startSignedInBackend
        assert.deepStrictEqual(yield* listed(client, "needs-review"), [])

        const direct = github.seedPullRequest({
          owner: "octo-org",
          repo: "glass",
          title: "Greet the world",
          author: "hubot",
          requestedReviewers: [VIEWER.login],
          checks: "SUCCESS",
          updatedAt: "2026-03-01T10:00:00Z",
          base,
          head,
        })

        const team = github.seedPullRequest({
          owner: "octo-org",
          repo: "glass",
          title: "Wave at the world",
          author: "mona",
          requestedTeams: [VIEWER.teams[0]],
          checks: "FAILURE",
          updatedAt: "2026-03-02T10:00:00Z",
          base,
          head,
        })

        const running = github.seedPullRequest({
          owner: "Effect-TS",
          repo: "effect",
          author: null,
          requestedReviewers: [VIEWER.login],
          checks: "PENDING",
          updatedAt: "2026-02-01T10:00:00Z",
          base,
          head,
        })

        github.seedPullRequest({
          owner: "other-org",
          repo: "unfollowed",
          requestedReviewers: [VIEWER.login],
          base,
          head,
        })

        const unchecked = github.seedPullRequest({
          owner: "octo-org",
          repo: "glass",
          requestedReviewers: [VIEWER.login],
          updatedAt: "2026-01-15T10:00:00Z",
          base,
          head,
        })

        yield* client.FollowRepository({ input: "octo-org/glass" })
        yield* client.FollowRepository({ input: "effect-ts/effect" })

        assert.deepStrictEqual(yield* listed(client, "needs-review"), [
          new RepositoryPullRequests({
            repository: new FollowedRepository({ owner: "effect-ts", repo: "effect" }),
            pullRequests: [summary(running, "running")],
          }),
          new RepositoryPullRequests({
            repository: new FollowedRepository({ owner: "octo-org", repo: "glass" }),
            pullRequests: [
              summary(team, "failing"),
              summary(direct, "passing"),
              summary(unchecked, "unavailable"),
            ],
          }),
        ])
      }),
  )

  it.live("finds user and team requests beyond the first reviewer page", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      yield* client.FollowRepository({ input: "octo-org/glass" })
      const reviewers = Array.from({ length: 101 }, (_, i) => `reviewer-${i}`)
      const seed = { owner: "octo-org", repo: "glass", base, head }

      const direct = github.seedPullRequest({
        ...seed,
        requestedReviewers: [...reviewers, VIEWER.login.toUpperCase()],
      })

      const team = github.seedPullRequest({
        ...seed,
        requestedReviewers: reviewers,
        requestedTeams: [VIEWER.teams[0]],
      })

      assert.deepStrictEqual(numbers(yield* listed(client, "needs-review")), [
        { repository: "octo-org/glass", numbers: [team.number, direct.number] },
      ])
    }),
  )

  it.live("lists every requested PR, newest first, without paging", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend

      const seeded = Array.from({ length: 205 }, (_, index) =>
        github.seedPullRequest({
          owner: "octo-org",
          repo: "busy",
          requestedReviewers: [VIEWER.login],
          updatedAt: minute(index),
          base,
          head,
        }),
      )

      yield* client.FollowRepository({ input: "octo-org/busy" })

      assert.deepStrictEqual(numbers(yield* listed(client, "needs-review")), [
        { repository: "octo-org/busy", numbers: seeded.toReversed().map((pr) => pr.number) },
      ])
    }),
  )
})

describe("PR list membership", () => {
  it.live("includes touched PRs in Reviewing alongside outstanding review requests", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      const seed = { owner: "octo-org", repo: "glass", base, head }
      const requested = { ...seed, requestedReviewers: [VIEWER.login] }
      const mine = { ...seed, author: VIEWER.login }

      const reviewedAs = (state: "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED") => {
        const pr = github.seedPullRequest(seed)
        pr.addReview({ author: VIEWER.login.toUpperCase(), state })

        return pr
      }

      const prs = {
        requested: github.seedPullRequest(requested),
        teamRequestedWithDrafts: github.seedPullRequest({
          ...seed,
          requestedTeams: [VIEWER.teams[0]],
          pendingReview: drafts,
        }),
        reRequestedAfterReview: approved(github.seedPullRequest(requested)),
        commentedWhileRequested: github.seedPullRequest(requested),
        requestedOfSomeoneElse: github.seedPullRequest({ ...seed, requestedReviewers: ["mona"] }),
        requestedOfAnotherTeam: github.seedPullRequest({
          ...seed,
          requestedTeams: ["octo-org/other-team"],
        }),
        privateDraftsOnly: github.seedPullRequest({ ...seed, pendingReview: drafts }),
        emptyPendingReview: github.seedPullRequest({ ...seed, pendingReview: { drafts: [] } }),
        reviewed: approved(github.seedPullRequest(seed)),
        changesRequested: reviewedAs("CHANGES_REQUESTED"),
        reviewCommented: reviewedAs("COMMENTED"),
        dismissed: reviewedAs("DISMISSED"),
        commented: github.seedPullRequest(seed),
        inlineCommented: github.seedPullRequest(seed),
        reviewedLongAgo: approved(
          github.seedPullRequest({ ...seed, updatedAt: "2019-05-01T10:00:00Z" }),
        ),
        openedOnly: github.seedPullRequest(seed),
        openedWhileRequested: github.seedPullRequest(requested),
        othersFeedbackOnly: github.seedPullRequest(seed),
        othersDraftReviewed: approved(
          github.seedPullRequest({ ...requested, isDraft: true, pendingReview: drafts }),
        ),
        closedReviewed: approved(github.seedPullRequest({ ...requested, state: "CLOSED" })),
        mergedReviewed: approved(github.seedPullRequest({ ...seed, state: "MERGED" })),
        mine: github.seedPullRequest(mine),
        myDraft: github.seedPullRequest({ ...mine, isDraft: true }),
        myClosed: github.seedPullRequest({ ...mine, state: "CLOSED" }),
      }

      prs.reRequestedAfterReview.requestReview(VIEWER.login)
      prs.commentedWhileRequested.addComment({ author: VIEWER.login, bodyHtml: "<p>Hi</p>" })
      prs.commented.addComment({ author: VIEWER.login, bodyHtml: "<p>Nice</p>" })
      prs.inlineCommented.addReviewThread({
        path: "README.md",
        line: 1,
        comments: [{ author: VIEWER.login, bodyHtml: "<p>Nice</p>" }],
      })
      prs.othersFeedbackOnly.addComment({ author: "mona", bodyHtml: "<p>Hmm</p>" })
      prs.othersFeedbackOnly.addReview({ author: "mona", state: "APPROVED" })
      prs.mine.addComment({ author: VIEWER.login, bodyHtml: "<p>Ready</p>" })
      yield* client.FollowRepository({ input: "octo-org/glass" })

      for (const pr of [prs.openedOnly, prs.openedWhileRequested]) {
        yield* openPullRequest(client, new PullRequestRef(pr))
      }

      assert.deepStrictEqual(yield* membership(client, prs), {
        requested: ["needs-review"],
        teamRequestedWithDrafts: ["needs-review", "reviewing"],
        reRequestedAfterReview: ["needs-review", "reviewing"],
        commentedWhileRequested: ["needs-review"],
        requestedOfSomeoneElse: [],
        requestedOfAnotherTeam: [],
        privateDraftsOnly: ["reviewing"],
        emptyPendingReview: [],
        reviewed: ["reviewing"],
        changesRequested: ["reviewing"],
        reviewCommented: ["reviewing"],
        dismissed: ["reviewing"],
        commented: [],
        inlineCommented: [],
        reviewedLongAgo: ["reviewing"],
        openedOnly: ["reviewing"],
        openedWhileRequested: ["needs-review", "reviewing"],
        othersFeedbackOnly: [],
        othersDraftReviewed: [],
        closedReviewed: [],
        mergedReviewed: [],
        mine: ["my-prs"],
        myDraft: ["my-prs"],
        myClosed: [],
      })
    }),
  )

  it.live("keeps Reviewing resumable as GitHub clears, renews, and closes review requests", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      yield* client.FollowRepository({ input: "octo-org/glass" })
      const seed = { owner: "octo-org", repo: "glass", base, head }

      const prs = {
        reviewed: github.seedPullRequest({ ...seed, requestedReviewers: [VIEWER.login] }),
        teamCleared: github.seedPullRequest({ ...seed, requestedTeams: [VIEWER.teams[0]] }),
        teamClearedAfterComment: github.seedPullRequest({
          ...seed,
          requestedTeams: [VIEWER.teams[0]],
        }),
        backToDraft: github.seedPullRequest({ ...seed, pendingReview: drafts }),
        merged: github.seedPullRequest({ ...seed, pendingReview: drafts }),
      }

      prs.reviewed.addReview({ author: VIEWER.login, state: "COMMENTED" })
      prs.teamCleared.requestedTeams.clear()
      prs.teamClearedAfterComment.addComment({ author: VIEWER.login, bodyHtml: "<p>Hi</p>" })
      prs.teamClearedAfterComment.requestedTeams.clear()
      prs.backToDraft.edit({ isDraft: true })
      prs.merged.edit({ state: "MERGED" })

      assert.deepStrictEqual(yield* membership(client, prs), {
        reviewed: ["reviewing"],
        teamCleared: [],
        teamClearedAfterComment: [],
        backToDraft: [],
        merged: [],
      })

      prs.reviewed.requestReview(VIEWER.login)
      prs.backToDraft.edit({ isDraft: false })

      assert.deepStrictEqual(yield* membership(client, prs), {
        reviewed: ["needs-review", "reviewing"],
        teamCleared: [],
        teamClearedAfterComment: [],
        backToDraft: ["reviewing"],
        merged: [],
      })
    }),
  )

  it.live("lists every qualifying Reviewing PR beyond GitHub's first page of open PRs", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      const seed = { owner: "octo-org", repo: "busy", base, head }

      Array.from({ length: 150 }, (_, index) =>
        github.seedPullRequest({ ...seed, updatedAt: minute(2 * index + 1) }),
      )

      const drafting = github.seedPullRequest({
        ...seed,
        updatedAt: minute(0),
        pendingReview: drafts,
      })

      const reviewed = github.seedPullRequest({ ...seed, updatedAt: minute(400) })
      reviewed.addReview({ author: VIEWER.login, state: "APPROVED" })
      yield* client.FollowRepository({ input: "octo-org/busy" })

      assert.deepStrictEqual(numbers(yield* listed(client, "reviewing")), [
        { repository: "octo-org/busy", numbers: [reviewed.number, drafting.number] },
      ])
    }),
  )
})

describe("Keeping up with GitHub", () => {
  it.live("catches up on what changed since the last sync without reading every PR", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      const seed = { owner: "octo-org", repo: "glass", requestedReviewers: [VIEWER.login] }

      const [closing, ...others] = Array.from({ length: 150 }, (_, index) =>
        github.seedPullRequest({ ...seed, updatedAt: minute(index), base, head }),
      )

      yield* follow(client, "octo-org/glass")
      const firstSync = github.graphQLRequests.length
      closing!.edit({ state: "CLOSED" })
      const added = github.seedPullRequest({ ...seed, base, head })

      assert.deepStrictEqual(numbers(yield* listed(client, "needs-review")), [
        {
          repository: "octo-org/glass",
          numbers: [added, ...others.toReversed()].map((pr) => pr.number),
        },
      ])
      assert.deepStrictEqual(operations(github).slice(firstSync), [
        "SearchPullRequests",
        "PullRequestObservations",
        "PullRequestObservations",
      ])
    }),
  )

  it.live("reads every PR again after ten minutes, catching changes that skip updatedAt", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() })
      const { github, client } = yield* startSignedInBackend
      yield* client.FollowRepository({ input: "octo-org/glass" })

      const pr = github.seedPullRequest({
        owner: "octo-org",
        repo: "glass",
        requestedTeams: [VIEWER.teams[0]],
        updatedAt: minute(0),
        base,
        head,
      })

      const requested = Effect.map(listed(client, "needs-review"), (repositories) =>
        repositories.flatMap((listing) => listing.pullRequests.map((each) => each.ref.number)),
      )

      assert.deepStrictEqual(yield* requested, [pr.number])
      pr.requestedTeams.clear()
      assert.deepStrictEqual(yield* requested, [pr.number])

      vi.advanceTimersByTime(10 * 60_000)
      assert.deepStrictEqual(yield* requested, [])
      assert.include(operations(github), "RepositoryPullRequests")
    }),
  )

  it.live("reads checks for listed PRs only, and shows them as they change", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      yield* follow(client, "octo-org/glass")
      const seed = { owner: "octo-org", repo: "glass", base, head }

      const pr = github.seedPullRequest({
        ...seed,
        requestedReviewers: [VIEWER.login],
        checks: "PENDING",
      })

      github.seedPullRequest({ ...seed, checks: "SUCCESS" })

      const checks = Effect.map(
        listed(client, "needs-review"),
        ([glass]) => glass?.pullRequests.map((each) => each.checks) ?? [],
      )

      assert.deepStrictEqual(yield* checks, ["running"])
      pr.checks = "SUCCESS"
      assert.deepStrictEqual(yield* checks, ["passing"])
      assert.deepStrictEqual(
        github.graphQLRequests.flatMap((request) =>
          request.operationName === "PullRequestObservations" ? [request.variables.ids] : [],
        ),
        [[pr.id], [pr.id]],
      )
    }),
  )

  it.live("marks held checks stale after a failed read and drops a previous head's result", () =>
    Effect.gen(function* () {
      let failChecks = false

      const github = yield* startFakeGitHub({
        beforeRequest: ({ graphql }) =>
          failChecks && graphql?.operationName === "PullRequestObservations" ? 503 : undefined,
      })

      const { client } = yield* startBackend({
        GH_TOKEN: VIEWER.token,
        GLASS_GITHUB_API_URL: github.url,
      })

      yield* client.FollowRepository({ input: "octo-org/glass" })

      const pr = github.seedPullRequest({
        owner: "Octo-Org",
        repo: "Glass",
        requestedReviewers: [VIEWER.login],
        checks: "SUCCESS",
        base,
        head,
      })

      const [fresh] = yield* listed(client, "needs-review")
      assert.strictEqual(fresh?.pullRequests[0]?.checks, "passing")

      failChecks = true
      const [held] = (yield* client.ListPullRequests())["needs-review"]
      assert.instanceOf(held, RepositoryUnavailable)
      assert.include(held.error.message, "Checks couldn't refresh")
      assert.strictEqual(held.pullRequests[0]?.checks, "passing")

      pr.push({ head: { sha: "h2", files: {} } })
      pr.checks = "PENDING"
      const [pushed] = (yield* client.ListPullRequests())["needs-review"]
      assert.instanceOf(pushed, RepositoryUnavailable)
      assert.strictEqual(pushed.pullRequests[0]?.checks, "unavailable")

      failChecks = false
      const [recovered] = yield* listed(client, "needs-review")
      assert.strictEqual(recovered?.pullRequests[0]?.checks, "running")
    }),
  )

  it.live("says checks couldn't refresh when GitHub times out on one of the PRs", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      yield* client.FollowRepository({ input: "octo-org/glass" })
      github.seedPullRequest({
        owner: "octo-org",
        repo: "glass",
        requestedReviewers: [VIEWER.login],
        base,
        head,
      })

      github.timingOutRepositories.add("octo-org/glass")
      const [listing] = (yield* client.ListPullRequests())["needs-review"]
      assert.instanceOf(listing, RepositoryUnavailable)
      assert.include(listing.error.message, "Checks couldn't refresh")
    }),
  )

  it.live("associates checks with the head observed after a push during a list read", () =>
    Effect.gen(function* () {
      let pushBeforeChecks: (() => void) | undefined
      let failChecks = false

      const github = yield* startFakeGitHub({
        beforeRequest: ({ graphql }) => {
          if (graphql?.operationName !== "PullRequestObservations") return undefined

          pushBeforeChecks?.()

          return failChecks ? 503 : undefined
        },
      })

      const { client } = yield* startBackend({
        GH_TOKEN: VIEWER.token,
        GLASS_GITHUB_API_URL: github.url,
      })

      yield* client.FollowRepository({ input: "octo-org/glass" })

      const pr = github.seedPullRequest({
        owner: "octo-org",
        repo: "glass",
        requestedReviewers: [VIEWER.login],
        checks: "SUCCESS",
        base,
        head,
      })

      pushBeforeChecks = () => {
        pr.push({ head: { sha: "h2", files: {} } })
        pr.checks = "PENDING"
      }

      const [pushed] = yield* listed(client, "needs-review")
      assert.strictEqual(pushed?.pullRequests[0]?.checks, "running")

      pushBeforeChecks = undefined
      failChecks = true
      const [held] = (yield* client.ListPullRequests())["needs-review"]
      assert.instanceOf(held, RepositoryUnavailable)
      assert.strictEqual(held.pullRequests[0]?.checks, "running")
    }),
  )

  it.live("keeps a failing repository's last rows listed beside healthy ones", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      yield* client.FollowRepository({ input: "octo-org/broken" })
      yield* client.FollowRepository({ input: "octo-org/glass" })
      yield* client.FollowRepository({ input: "octo-org/never" })
      const seed = { requestedReviewers: [VIEWER.login], base, head }
      const broken = github.seedPullRequest({ owner: "octo-org", repo: "broken", ...seed })
      github.unavailableRepositories.add("octo-org/never")

      const healthy = github.seedPullRequest({ owner: "octo-org", repo: "glass", ...seed })
      assert.deepStrictEqual(numbers((yield* client.ListPullRequests())["needs-review"]), [
        { repository: "octo-org/broken", numbers: [broken.number] },
        { repository: "octo-org/glass", numbers: [healthy.number] },
        { repository: "octo-org/never", unavailable: true, numbers: [] },
      ])

      github.unavailableRepositories.add("octo-org/broken")
      const [failed] = (yield* client.ListPullRequests())["needs-review"]
      assert.instanceOf(failed, RepositoryUnavailable)
      assert.instanceOf(failed.error, GitHubUnavailable)
      assert.deepStrictEqual(
        failed.pullRequests.map((each) => each.ref.number),
        [broken.number],
      )

      github.unavailableRepositories.clear()
      assert.deepStrictEqual(numbers(yield* listed(client, "needs-review")), [
        { repository: "octo-org/broken", numbers: [broken.number] },
        { repository: "octo-org/glass", numbers: [healthy.number] },
        { repository: "octo-org/never", numbers: [] },
      ])
    }),
  )
})

describe("When a Turn ends", () => {
  it.live("still says which repositories are unavailable, and keeps their PRs", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      yield* f.client.FollowRepository({ input: "glass-demo/other" })
      f.github.seedPullRequest({ ...greeterPullRequest(3, "feature/other"), repo: "other" })

      const thread = yield* f.start("hold:first")
      yield* f.transcript(thread.id, holding)
      yield* f.client.ListPullRequests()
      f.github.unavailableRepositories.add("glass-demo/other")
      yield* f.client.ListPullRequests()

      const lists = (expected: ReturnType<typeof numbers>) =>
        until(
          f.client
            .WatchPullRequests()
            .pipe(Stream.map((update) => numbers(listingsIn(update)?.["my-prs"] ?? []))),
          (listings) => Equal.equals(listings, expected),
          JSON.stringify(expected),
        )

      const other = { repository: "glass-demo/other", unavailable: true, numbers: [3] }
      yield* lists([{ repository: "glass-demo/greeter", numbers: [] }, other])

      f.github.seedPullRequest(greeterPullRequest(7, thread.branch!))
      yield* f.release("first")
      yield* lists([{ repository: "glass-demo/greeter", numbers: [7] }, other])

      f.github.unavailableRepositories.add("glass-demo/greeter")
      yield* f.send(thread.id, "Explain the greeting")
      yield* lists([{ repository: "glass-demo/greeter", unavailable: true, numbers: [7] }, other])
    }),
  )
})

describe("Watching", () => {
  it.live("syncs at once for a new watcher, then every 30 seconds while watched", () =>
    Effect.gen(function* () {
      const { gated, deadlineSet, passDeadline } = yield* gateDeadline(30_000)
      const github = yield* startFakeGitHub()

      const { client } = yield* startBackend({
        GH_TOKEN: VIEWER.token,
        GLASS_GITHUB_API_URL: github.url,
      }).pipe(Effect.provideService(Clock.Clock, gated))

      yield* client.FollowRepository({ input: "octo-org/glass" })
      const seed = { owner: "octo-org", repo: "glass", requestedReviewers: [VIEWER.login] }
      const first = github.seedPullRequest({ ...seed, base, head })
      const latest = yield* watching(client)

      yield* latest((update) => requestedNumbers(update).includes(first.number))
      yield* deadlineSet
      const second = github.seedPullRequest({ ...seed, base, head })
      yield* passDeadline

      yield* latest((update) => requestedNumbers(update).includes(second.number))
    }),
  )

  it.live("goes back to syncing every two minutes once the last watcher leaves", () =>
    Effect.gen(function* () {
      const { gated, deadlineSet } = yield* gateDeadline(120_000)
      const github = yield* startFakeGitHub()

      const { client } = yield* startBackend({
        GH_TOKEN: VIEWER.token,
        GLASS_GITHUB_API_URL: github.url,
      }).pipe(Effect.provideService(Clock.Clock, gated))

      yield* deadlineSet
      yield* client.FollowRepository({ input: "octo-org/glass" })
      yield* until(client.WatchPullRequests())

      yield* deadlineSet
    }),
  )

  it.live("tells watchers why a sync failed, until one succeeds", () =>
    Effect.gen(function* () {
      const { client, teams } = yield* startWithTeamsFailing
      yield* client.FollowRepository({ input: "octo-org/glass" })
      const latest = yield* watching(client)

      const failed = yield* latest(({ problem }) => problem !== null)
      assert.strictEqual(failed._tag, "ListFailed")
      assert.instanceOf(failed.problem, GitHubUnavailable)

      teams.failing = false
      yield* client.ListPullRequests()
      yield* latest((update) => Predicate.isTagged(update, "Listed") && update.problem === null)
    }),
  )

  it.effect("shows a new watcher a change that lands while it reads the lists", () =>
    Effect.gen(function* () {
      const repository = new FollowedRepository({ owner: "octo-org", repo: "glass" })
      const now = DateTime.makeUnsafe("2026-03-01T10:00:00Z")

      const mine: MirroredPullRequest = {
        id: "PR_1",
        ref: new PullRequestRef({ owner: "octo-org", repo: "glass", number: 1 }),
        url: "https://github.com/octo-org/glass/pull/1",
        title: "Greet the world",
        author: VIEWER.login,
        isDraft: false,
        createdAt: now,
        updatedAt: now,
        head: "h1",
        headBranch: null,
        checks: "passing",
        checksReadFailed: false,
        detailsReadFailed: false,
        mergeConflict: null,
        changesRequested: false,
        details: null,
        viewerIsAuthor: true,
        viewerHasDrafts: false,
        viewerHasSubmittedReview: false,
        requestedUsers: [],
        requestedTeams: [],
      }

      const mirrored = (pullRequests: ReadonlyArray<MirroredPullRequest>): Mirror => ({
        viewer: VIEWER.login,
        teams: [],
        repositories: [{ repository, fullyReadAt: now, syncedAt: now, pullRequests }],
      })

      const mirror = yield* SubscriptionRef.make<Mirror | undefined>(mirrored([]))
      const writes = yield* SubscriptionRef.make(0)
      const reading = yield* Deferred.make<void>()
      const changed = yield* Deferred.make<void>()
      let first = true

      const touchedPullRequests = () =>
        first
          ? Effect.sync(() => (first = false)).pipe(
              Effect.andThen(Deferred.succeed(reading, undefined)),
              Effect.andThen(Deferred.await(changed)),
              Effect.as([]),
            )
          : Effect.succeed([])

      const lists = yield* PullRequestLists.pipe(
        Effect.provide(
          PullRequestLists.layer.pipe(
            Layer.provide([
              Layer.mock(FollowedRepositories)({
                list: () => Effect.succeed([repository]),
                changes: SubscriptionRef.changes(writes),
              }),
              Layer.mock(TrackedRepositories)({ list: Effect.succeed([repository]) }),
              Layer.mock(GitHubClient)({ viewer: Effect.never }),
              Layer.mock(ActivityLog)({
                touchedPullRequests,
                changes: SubscriptionRef.changes(writes),
              }),
              Layer.mock(PullRequestMirror)({
                saved: SubscriptionRef.get(mirror),
                changes: SubscriptionRef.changes(mirror),
              }),
              Layer.mock(Threads)({
                whenNamed: Effect.void,
                whenNaming: Effect.never,
              }),
            ]),
          ),
        ),
      )

      const latest = yield* latestOf(lists.watch())

      yield* Deferred.await(reading)
      yield* SubscriptionRef.set(mirror, mirrored([mine]))
      yield* Deferred.succeed(changed, undefined)

      yield* latest((update) =>
        (listingsIn(update)?.["my-prs"] ?? []).some((listing) =>
          listing.pullRequests.some((pr) => pr.url === mine.url),
        ),
      )
    }),
  )

  it.live("clears a failed sync once a sync succeeds with nothing followed", () =>
    Effect.gen(function* () {
      const { client } = yield* startWithTeamsFailing
      yield* client.FollowRepository({ input: "octo-org/glass" })
      const latest = yield* watching(client)
      yield* latest(({ problem }) => problem !== null)

      yield* client.UnfollowRepository({
        repository: new FollowedRepository({ owner: "octo-org", repo: "glass" }),
      })
      yield* client.ListPullRequests()

      yield* latest(
        (update) =>
          Predicate.isTagged(update, "Listed") &&
          update.problem === null &&
          update.listings["needs-review"].length === 0,
      )
    }),
  )

  it.live("moves an opened PR into Reviewing for watchers without asking GitHub", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      yield* client.FollowRepository({ input: "octo-org/glass" })
      const pr = github.seedPullRequest({ owner: "octo-org", repo: "glass", base, head })
      const latest = yield* watching(client)
      yield* latest(Predicate.isTagged("Listed"))

      yield* openPullRequest(client, new PullRequestRef(pr))
      const asked = github.graphQLRequests.length

      const reviewing = yield* latest((update) =>
        (listingsIn(update)?.reviewing ?? []).some((listing) => listing.pullRequests.length > 0),
      )

      assert.deepStrictEqual(numbers(listingsIn(reviewing)?.reviewing ?? []), [
        { repository: "octo-org/glass", numbers: [pr.number] },
      ])
      assert.strictEqual(github.graphQLRequests.length, asked)
    }),
  )

  it.live(
    "shows a new watcher the lists saved by the last run when GitHub can't answer, replacing an unreadable saved file",
    () =>
      Effect.gen(function* () {
        const home = yield* isolatedHome
        yield* Effect.promise(async () => {
          await mkdir(join(home, ".project-glass"), { recursive: true })
          await writeFile(join(home, ".project-glass", "pull-requests.json"), "{ not json")
        })
        const github = yield* startFakeGitHub()
        const env = { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url }
        const { client, restart } = yield* restartableBackend(env, home)
        yield* client.FollowRepository({ input: "octo-org/glass" })
        const seed = { owner: "octo-org", repo: "glass", requestedReviewers: [VIEWER.login] }
        const pr = github.seedPullRequest({ ...seed, base, head })
        yield* client.ListPullRequests()
        pr.requestedReviewers.clear()
        github.unavailableRepositories.add("octo-org/glass")

        const restarted = yield* restart

        assert.deepStrictEqual(requestedNumbers(yield* firstUpdate(restarted.client)), [pr.number])
      }),
  )
})
