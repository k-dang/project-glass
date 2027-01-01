import { assert, describe, it } from "@effect/vitest"
import { PI_CLIENT_NAME } from "../agentHost/piGlassTools"
import { GlobalChatCaller } from "./McpCredentials"
import { RELAY_CLIENT_NAME } from "./toolAudience"
import { PullRequestRef, Revision } from "@glass/contracts"
import { Effect, type Redacted, Schema } from "effect"
import { type FakeGitHubRequest, startFakeGitHub } from "../../test/fakeGitHub"
import { VIEWER } from "../../test/fakePullRequest"
import { savedQueue, startBackend } from "../../test/harness"
import { connectMcp, decodeStructured, namesOffered, toolText } from "../../test/mcpClient"
import { subscribeArguments } from "../../test/pullRequestUpdates"

const startGlass = Effect.gen(function* () {
  const requests: Array<FakeGitHubRequest> = []

  const github = yield* startFakeGitHub({
    beforeRequest: (request) => {
      requests.push(request)

      return undefined
    },
  })

  const pr = github.seedPullRequest({
    owner: "acme",
    repo: "api",
    number: 42,
    title: "Greet by name",
    base: { sha: "b0", files: { "greet.ts": "hi\n" } },
    head: { sha: "h1", files: { "greet.ts": "hello name\n" } },
    changedFiles: [
      {
        path: "greet.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -1 +1 @@\n-hi\n+hello name",
      },
    ],
  })

  const backend = yield* startBackend({ GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url })

  const mcp = yield* connectMcp(
    backend.baseUrl,
    yield* backend.mcpCredentials.issue(
      GlobalChatCaller.make({
        globalChatId: "global-chat",
        sessionId: "global-session",
      }),
    ),
  )

  return { ...backend, github, requests, pr, mcp, call: mcp.call }
})

describe("Glass tools over MCP", () => {
  it.live("reads a PR at a Revision without recording an opening or changing the Queue", () =>
    Effect.gen(function* () {
      const { client, pr, call } = yield* startGlass
      const ref = new PullRequestRef(pr)
      yield* client.AddToQueue({ references: [ref] })
      const before = yield* client.ListActivity({ limit: 10 })

      const result = yield* call("read_pull_request", {
        pullRequest: { owner: "acme", repo: "api", number: 42 },
        revision: { base: "b0", head: "h1" },
      })

      assert.isFalse(result.isError, toolText(result))
      assert.include(toolText(result), "Greet by name")
      assert.include(toolText(result), "hello name")
      assert.deepStrictEqual(yield* client.ListActivity({ limit: 10 }), before)

      const [queued] = yield* savedQueue(client)

      assert.isFalse(queued?.openedSinceQueued)
    }),
  )

  it.live(
    "reads the PR as it is now when no Revision is given, fetching its files and comments once",
    () =>
      Effect.gen(function* () {
        const { requests, pr, call } = yield* startGlass
        pr.push({ head: { sha: "h2", files: { "greet.ts": "hello again\n" } } })
        requests.length = 0

        const result = yield* call("read_pull_request", {
          pullRequest: { owner: "acme", repo: "api", number: 42 },
        })

        assert.deepInclude(decodeStructured(Schema.Struct({ revision: Revision }))(result), {
          revision: new Revision({ base: "b0", head: "h2" }),
        })
        assert.deepStrictEqual(
          requests
            .map(({ graphql, method, path }) => graphql?.operationName ?? `${method} ${path}`)
            .toSorted(),
          [
            "TourInput",
            "TourInput",
            "GET /repos/acme/api/pulls/42/files",
            "PullRequestReviewThreads",
            "PullRequestComments",
            "PullRequestReviews",
            "PullRequestRevision",
          ].toSorted(),
        )
      }),
  )

  it.live("explains a PR GitHub can't find as a tool failure", () =>
    Effect.gen(function* () {
      const { call } = yield* startGlass

      const result = yield* call("read_pull_request", {
        pullRequest: { owner: "acme", repo: "api", number: 99 },
      })

      assert.isTrue(result.isError)
      assert.include(toolText(result), "GitHub has no such PR")
    }),
  )

  it.live("explains a PR the user's login may not read as a tool failure", () =>
    Effect.gen(function* () {
      const { github, call } = yield* startGlass
      github.failNextGraphQL({ type: "FORBIDDEN", message: "Resource protected by SAML." })

      const result = yield* call("read_pull_request", {
        pullRequest: { owner: "acme", repo: "api", number: 42 },
      })

      assert.isTrue(result.isError)
      assert.include(toolText(result), "Resource protected by SAML.")
    }),
  )

  it.live(
    "refuses a Thread's tools to a caller that isn't a Thread, even one naming itself a Thread's host",
    () =>
      Effect.gen(function* () {
        const { baseUrl, mcpCredentials } = yield* startGlass

        const posing = yield* connectMcp(
          baseUrl,
          yield* mcpCredentials.issue(
            GlobalChatCaller.make({ globalChatId: "global-chat", sessionId: "posing-session" }),
          ),
          "glass-agent-host",
        )

        const result = yield* posing.call("pin_highlight", {
          title: "Greeting",
          note: "The page it shows on",
          target: "https://example.com/",
        })

        assert.isTrue(result.isError)
        assert.include(toolText(result), "Only a Thread's agent pins Highlights.")
      }),
  )

  it.live(
    "offers the user's lists and review tools to every caller but Threads' hosts, the input tools to Outside agents alone, and started work to all but them",
    () =>
      Effect.gen(function* () {
        const { baseUrl, mcpCredentials, outsideAgents } = yield* startGlass

        const globalChat = yield* mcpCredentials.issue(
          GlobalChatCaller.make({ globalChatId: "global-chat", sessionId: "global-session" }),
        )

        const offered = (bearer: Redacted.Redacted, clientName: string) =>
          connectMcp(baseUrl, bearer, clientName).pipe(Effect.flatMap(namesOffered))

        const notForThreads = [
          "list_pull_requests",
          "list_queue",
          "list_to_dos",
          "list_recent_activity",
          "read_agent_review",
          "start_agent_review",
          "list_inbox",
          "list_recent_events",
        ]

        const input = ["request_input", "get_input_result"]

        const leadTools = ["ask_user"]

        const outsideAgent = yield* outsideAgents.issue("Claude Code")
        const toThreads = yield* offered(globalChat, RELAY_CLIENT_NAME)

        const toGlobalChat = yield* offered(globalChat, PI_CLIENT_NAME)

        const refused = yield* (yield* connectMcp(baseUrl, globalChat)).call("request_input", {
          type: "question",
          blocking: false,
          title: "Ship it?",
        })

        assert.includeMembers(toGlobalChat, notForThreads)
        assert.notIncludeMembers(toGlobalChat, input)
        assert.isTrue(refused.isError)
        assert.include(toolText(refused), "Only outside agents ask in the Inbox")
        const toOutsideAgent = yield* offered(outsideAgent, "Claude Code")
        assert.includeMembers(toOutsideAgent, [...notForThreads, ...input])
        assert.notInclude(toOutsideAgent, "list_started_work")
        assert.notInclude(toOutsideAgent, "show_visualization")
        assert.notInclude([...toOutsideAgent, ...toGlobalChat], "hand_off_thread")
        assert.include(toThreads, "hand_off_thread")
        assert.include(toGlobalChat, "show_visualization")
        assert.include(toThreads, "show_visualization")
        assert.include(toGlobalChat, "list_started_work")
        assert.notIncludeMembers(toGlobalChat, leadTools)
        assert.include(toThreads, "list_threads")
        assert.include(toThreads, "list_started_work")
        assert.deepStrictEqual(
          toThreads.filter((name) => [...notForThreads, ...input].includes(name)),
          [],
        )
      }),
  )

  it.live("marks the tools that refuse every other Thread as only for Leads", () =>
    Effect.gen(function* () {
      const { glassToolRelay } = yield* startGlass

      assert.sameMembers(
        (yield* glassToolRelay.tools).flatMap(({ name, leadsOnly }) => (leadsOnly ? [name] : [])),
        ["ask_user", "answer_thread_question", "settle_thread", "stop_thread", "delete_note"],
      )
    }),
  )

  it.live(
    "offers the Subscription tools to Threads' hosts alone, and refuses an Outside agent posing as one",
    () =>
      Effect.gen(function* () {
        const { baseUrl, mcpCredentials, outsideAgents, mcp } = yield* startGlass
        const outsideAgent = yield* connectMcp(baseUrl, yield* outsideAgents.issue("Claude Code"))

        const globalChat = yield* connectMcp(
          baseUrl,
          yield* mcpCredentials.issue(
            GlobalChatCaller.make({ globalChatId: "global-chat", sessionId: "global-session" }),
          ),
          "glass-pi",
        )

        const posing = yield* connectMcp(
          baseUrl,
          yield* outsideAgents.issue("Posing"),
          "glass-agent-host",
        )

        const offered = (connected: typeof mcp) =>
          namesOffered(connected).pipe(
            Effect.map((names) => names.filter((name) => name.includes("subscri"))),
          )

        const result = yield* posing.call(
          "subscribe",
          subscribeArguments("Keep it green", { owner: "octo-org", repo: "glass", number: 7 }),
        )

        const subscriptionTools = ["subscribe", "list_subscriptions", "end_subscription"]

        assert.deepStrictEqual(yield* offered(mcp), [])
        assert.deepStrictEqual(yield* offered(outsideAgent), [])
        assert.deepStrictEqual(yield* offered(globalChat), [])
        assert.deepStrictEqual(yield* offered(posing), subscriptionTools)
        assert.isTrue(result.isError)
        assert.include(toolText(result), "Only a Thread's agent has Subscriptions.")
      }),
  )
})
