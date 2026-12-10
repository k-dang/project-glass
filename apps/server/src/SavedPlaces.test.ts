import { assert, it } from "@effect/vitest"
import {
  type ThreadDestination,
  PullRequestRef,
  Revision,
  type ReviewDestination,
} from "@glass/contracts"
import { DateTime, Effect } from "effect"
import { isolatedHome, startBackend } from "../test/harness"
import { startFakeGitHub } from "../test/fakeGitHub"
import { VIEWER } from "../test/fakePullRequest"

it.live(
  "keeps one saved place per area, newest first, across restarts while GitHub is unavailable",
  () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const requests: Array<string> = []

      const github = yield* startFakeGitHub({
        beforeRequest: ({ path }) => {
          requests.push(path)

          return 503
        },
      })

      const env = { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url }

      const destination: ReviewDestination = {
        area: "reviews",
        login: VIEWER.login,
        pullRequest: new PullRequestRef({ owner: "octo-org", repo: "glass", number: 42 }),
        revision: new Revision({ base: "b0", head: "h1" }),
        position: { tab: "changes", file: "server.ts", order: "tour" },
      }

      const thread: ThreadDestination = {
        area: "threads",
        threadId: "agent-1",
      }

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* startBackend(env, home)
          assert.deepStrictEqual(yield* client.GetSavedPlaces(), [])

          const saved = yield* client.SavePlace({ destination })
          assert.deepStrictEqual(saved.destination, destination)
          assert.isTrue(DateTime.toEpochMillis(saved.savedAt) <= Date.now())
          yield* client.SavePlace({ destination: thread })
        }),
      )

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* startBackend(env, home)
          const places = yield* client.GetSavedPlaces()
          assert.sameDeepMembers(
            places.map((place) => place.destination),
            [thread, destination],
          )

          yield* client.SavePlace({
            destination: {
              ...destination,
              pullRequest: new PullRequestRef({ owner: "octo-org", repo: "glass", number: 43 }),
              position: { tab: "files", file: "README.md" },
            },
          })
        }),
      )

      const { client } = yield* startBackend(env, home)
      const [latest, ...rest] = yield* client.GetSavedPlaces()
      assert.deepInclude(latest?.destination, {
        pullRequest: new PullRequestRef({ owner: "octo-org", repo: "glass", number: 43 }),
        position: { tab: "files", file: "README.md" },
      })
      assert.deepStrictEqual(
        rest.map((place) => place.destination),
        [thread],
      )
      assert.deepStrictEqual(requests, [])
    }),
)
