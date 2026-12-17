import { assert, describe, it } from "@effect/vitest"
import {
  Activity,
  ActivityLogError,
  ActivityPullRequest,
  ActivityToDo,
  FileViewed,
  FollowedRepository,
  type PullRequestListings,
  PullRequestOpened,
  PullRequestRef,
  RepositoryPullRequests,
  Revision,
  ToDoAdded,
  ToDoDone,
} from "@glass/contracts"
import { DateTime, Effect, Match, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { startFakeGitHub } from "../test/fakeGitHub"
import { VIEWER } from "../test/fakePullRequest"
import { isolatedHome, openPullRequest, restartableBackend } from "../test/harness"

const pullRequest = new ActivityPullRequest({
  ref: new PullRequestRef({ owner: "acme", repo: "api", number: 42 }),
  title: "Greet them warmly",
  revision: new Revision({ base: "b0", head: "h1" }),
})

const opened = PullRequestOpened.make({ pullRequest })

const viewed = (path: string) => FileViewed.make({ pullRequest, path })

const decodeActivity = Schema.decodeUnknownSync(Schema.fromJsonString(Activity))

const encodeActivity = Schema.encodeSync(Activity)

const startSignedInBackend = Effect.fnUntraced(function* (home: string) {
  const github = yield* startFakeGitHub()

  return yield* restartableBackend(
    { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url },
    home,
  )
})

const reviewingNumbers = (listings: PullRequestListings) =>
  listings.reviewingProblem === null
    ? listings.reviewing.flatMap((group) =>
        Match.valueTags(group, {
          RepositoryPullRequests: ({ pullRequests }) => pullRequests.map((pr) => pr.ref.number),
          RepositoryUnavailable: ({ error }) => assert.fail(error.message),
        }),
      )
    : assert.fail(listings.reviewingProblem.message)

const readLog = (home: string) => {
  const database = new DatabaseSync(join(home, ".project-glass", "glass.db"), { readOnly: true })

  try {
    return database
      .prepare("SELECT kind, payload, occurred_at, login FROM activity ORDER BY id")
      .all()
      .map((row) => ({
        kind: row["kind"],
        activity: decodeActivity(row["payload"]),
        occurredAt: DateTime.makeUnsafe(String(row["occurred_at"])),
        login: row["login"],
      }))
  } finally {
    database.close()
  }
}

describe("Activity log", () => {
  it.live("lists the current Connection's Activity newest first, a page at a time", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const { client } = yield* startSignedInBackend(home)

      const activities = [opened, viewed("a.ts"), viewed("b.ts")]

      for (const activity of activities) yield* client.RecordActivity(activity)

      const database = new DatabaseSync(join(home, ".project-glass", "glass.db"))

      try {
        database
          .prepare("INSERT INTO activity (kind, payload, occurred_at, login) VALUES (?, ?, ?, ?)")
          .run(
            "PullRequestOpened",
            JSON.stringify(encodeActivity(opened)),
            new Date().toISOString(),
            "another-user",
          )
      } finally {
        database.close()
      }

      const firstPage = yield* client.ListActivity({ limit: 2 })
      assert.strictEqual(firstPage.nextBeforeId, firstPage.activities[1]!.id)
      yield* client.RecordActivity(viewed("new.ts"))
      const secondPage = yield* client.ListActivity({ limit: 2, beforeId: firstPage.nextBeforeId! })
      const combined = [...firstPage.activities, ...secondPage.activities]

      assert.deepStrictEqual(
        firstPage.activities.map(({ activity }) => activity),
        activities.toReversed().slice(0, 2),
      )
      assert.deepStrictEqual(
        combined.map(({ activity }) => activity),
        activities.toReversed(),
      )
      assert.isNull(secondPage.nextBeforeId)
      assert.deepStrictEqual(
        combined.map(({ occurredAt }) => occurredAt),
        readLog(home)
          .slice(0, 3)
          .toReversed()
          .map(({ occurredAt }) => occurredAt),
      )
    }),
  )

  it.live("counts the viewer's Activity across 90 local days including the fall clock change", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const { client } = yield* startSignedInBackend(home)
      const database = new DatabaseSync(join(home, ".project-glass", "glass.db"))
      const now = new Date(2026, 10, 4, 15, 30)
      const midnight = (day: number) => new Date(now.getFullYear(), now.getMonth(), day)
      const first = midnight(4 - 89)

      try {
        const insert = database.prepare(
          "INSERT INTO activity (kind, payload, occurred_at, login) VALUES (?, '{}', ?, ?)",
        )

        const record = (kind: Activity["_tag"], at: Date, login: string = VIEWER.login) =>
          insert.run(kind, at.toISOString(), login)

        record("ReplySent", new Date(first.getTime() - 1))
        record("ThreadStarted", first)
        record("ReplySent", midnight(1))
        record("ReplySent", new Date(midnight(2).getTime() - 1))
        record("ReplySent", midnight(2))
        record("ReviewSubmitted", midnight(2), VIEWER.login.toUpperCase())
        record("FileViewed", midnight(3))
        record("ToDoDone", midnight(3), "another-user")

        for (let i = 0; i < 100; i++) record("ToDoDone", midnight(4))
        record("ThreadStarted", midnight(5))
      } finally {
        database.close()
      }

      const days = yield* client.ListActivityDays({
        now: DateTime.fromDateUnsafe(now),
      })

      assert.deepStrictEqual(
        days.map(({ day }) => day),
        Array.from({ length: 90 }, (_, index) => midnight(4 - 89 + index).getTime()),
      )
      assert.strictEqual(days[0]!.ThreadStarted, 1)
      assert.strictEqual(days[0]!.ReplySent, 0)
      assert.deepStrictEqual(
        days
          .slice(-4)
          .map((row) => [row.ReviewSubmitted, row.ReplySent, row.ThreadStarted, row.ToDoDone]),
        [
          [0, 2, 0, 0],
          [1, 1, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 100],
        ],
      )
    }),
  )

  it.live("skips an unreadable Activity and keeps listing the rest", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const { client } = yield* startSignedInBackend(home)
      yield* client.RecordActivity(opened)
      const database = new DatabaseSync(join(home, ".project-glass", "glass.db"))

      try {
        database
          .prepare("INSERT INTO activity (kind, payload, occurred_at, login) VALUES (?, ?, ?, ?)")
          .run("PullRequestOpened", "{}", new Date().toISOString(), VIEWER.login)
      } finally {
        database.close()
      }

      yield* client.RecordActivity(viewed("a.ts"))

      const page = yield* client.ListActivity({ limit: 2 })

      assert.deepStrictEqual(
        page.activities.map(({ activity }) => activity),
        [viewed("a.ts")],
      )
      const unreadable = yield* client.ListActivity({ limit: 1, beforeId: page.activities[0]!.id })
      assert.deepStrictEqual(unreadable.activities, [])
      assert.strictEqual(unreadable.nextBeforeId, page.nextBeforeId)
      const last = yield* client.ListActivity({ limit: 1, beforeId: unreadable.nextBeforeId! })
      assert.deepStrictEqual(
        last.activities.map(({ activity }) => activity),
        [opened],
      )
      assert.isNull(last.nextBeforeId)
    }),
  )

  it.live(
    "records the current identity after an account change and keeps resume history separate",
    () =>
      Effect.gen(function* () {
        const home = yield* isolatedHome
        const github = yield* startFakeGitHub()

        const seed = {
          owner: "acme",
          repo: "api",
          base: { sha: "b0", files: {} },
          head: { sha: "h1", files: {} },
        }

        const alicePr = github.seedPullRequest({ ...seed, number: 42 })
        const bobPr = github.seedPullRequest({ ...seed, number: 43 })
        let login = "alice"

        const fetch: typeof globalThis.fetch = async (input, init) => {
          const request = new Request(input, init)

          return new URL(request.url).pathname === "/user"
            ? Response.json({ login })
            : globalThis.fetch(request)
        }

        const { client } = yield* restartableBackend(
          { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url },
          home,
        ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch))

        yield* client.FollowRepository({ input: "acme/api" })
        yield* openPullRequest(client, new PullRequestRef(alicePr))
        login = "bob"
        assert.strictEqual((yield* client.GetConnection()).login, "bob")
        yield* openPullRequest(client, new PullRequestRef(bobPr))

        assert.deepStrictEqual(
          readLog(home).map((entry) => entry.login),
          ["alice", "bob"],
        )

        for (const [viewer, expected] of [
          ["alice", 42],
          ["bob", 43],
        ] as const) {
          login = viewer

          const numbers = reviewingNumbers(yield* client.ListPullRequests())

          assert.deepStrictEqual(numbers, [expected])
        }
      }),
  )

  it.live("records adding a to-do and each time it's done, without resuming a PR", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const { client } = yield* startSignedInBackend(home)
      yield* client.FollowRepository({ input: "acme/api" })

      yield* client.AddToDo({ title: "Write the release notes", notes: "" })
      yield* client.SetToDoDone({ id: 1, done: true })
      yield* client.SetToDoDone({ id: 1, done: true })
      yield* client.EditToDo({ id: 1, title: "Ship the release notes", notes: "" })
      yield* client.SetToDoDone({ id: 1, done: false })
      yield* client.SetToDoDone({ id: 1, done: true })
      yield* client.DeleteToDo({ id: 1 })

      assert.deepStrictEqual(
        readLog(home).map(({ activity }) => activity),
        [
          ToDoAdded.make({ toDo: new ActivityToDo({ id: 1, title: "Write the release notes" }) }),
          ToDoDone.make({ toDo: new ActivityToDo({ id: 1, title: "Write the release notes" }) }),
          ToDoDone.make({ toDo: new ActivityToDo({ id: 1, title: "Ship the release notes" }) }),
        ],
      )
      assert.deepStrictEqual(reviewingNumbers(yield* client.ListPullRequests()), [])
    }),
  )

  it.live("resumes touched PRs after restarting, scoped to the current Connection", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const github = yield* startFakeGitHub()

      const seed = {
        owner: "acme",
        repo: "api",
        base: { sha: "b0", files: {} },
        head: { sha: "h1", files: {} },
      }

      const touched = github.seedPullRequest({ ...seed, number: 42 })
      github.seedPullRequest({ ...seed, number: 43 })
      const env = { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url }

      const { client, restart } = yield* restartableBackend(env, home)
      yield* client.FollowRepository({ input: "acme/api" })
      yield* openPullRequest(client, new PullRequestRef(touched))
      yield* openPullRequest(client, new PullRequestRef(touched))

      const database = new DatabaseSync(join(home, ".project-glass", "glass.db"))

      try {
        database
          .prepare("INSERT INTO activity (kind, payload, occurred_at, login) VALUES (?, ?, ?, ?)")
          .run(
            "PullRequestOpened",
            JSON.stringify(
              encodeActivity(
                PullRequestOpened.make({
                  pullRequest: new ActivityPullRequest({
                    ref: new PullRequestRef({ owner: "acme", repo: "api", number: 43 }),
                    title: pullRequest.title,
                    revision: pullRequest.revision,
                  }),
                }),
              ),
            ),
            new Date().toISOString(),
            "another-user",
          )
      } finally {
        database.close()
      }

      const restarted = (yield* restart).client

      const numbers = reviewingNumbers(yield* restarted.ListPullRequests())

      assert.deepStrictEqual(numbers, [42])

      touched.edit({ state: "MERGED" })
      assert.deepStrictEqual((yield* restarted.ListPullRequests()).reviewing, [
        new RepositoryPullRequests({
          repository: new FollowedRepository({ owner: "acme", repo: "api" }),
          pullRequests: [],
        }),
      ])
    }),
  )

  it.live("reports unreadable resume history without preventing other PR lists", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const { client } = yield* startSignedInBackend(home)
      yield* client.FollowRepository({ input: "acme/api" })
      const database = new DatabaseSync(join(home, ".project-glass", "glass.db"))

      try {
        database
          .prepare("INSERT INTO activity (kind, payload, occurred_at, login) VALUES (?, ?, ?, ?)")
          .run(
            "PullRequestOpened",
            JSON.stringify({ pullRequest: { ref: {} } }),
            new Date().toISOString(),
            VIEWER.login,
          )
      } finally {
        database.close()
      }

      const listings = yield* client.ListPullRequests()
      assert.deepStrictEqual(
        listings.reviewingProblem,
        new ActivityLogError({
          message: "Couldn't load the PRs you've touched in Glass. Try again.",
        }),
      )
      assert.strictEqual(listings["needs-review"][0]?._tag, "RepositoryPullRequests")
    }),
  )
})
