import { assert, describe, it } from "@effect/vitest"
import { defaultReviewPrompt, FollowedRepository, PullRequestRef, ToDo } from "@glass/contracts"
import { Deferred, Effect, Fiber, Schema, Stream } from "effect"
import { startFakeGitHub } from "../../test/fakeGitHub"
import { VIEWER } from "../../test/fakePullRequest"
import { savedReviewQueue, startBackend } from "../../test/harness"
import {
  connectGlobalChat,
  connectMcp,
  decodeStructured,
  namesOffered,
  toolText,
} from "../../test/mcpClient"
import { watchSettledIds } from "../../test/standings"
import { holding, settled, threadsFixture } from "../../test/threadsFixture"
import { until } from "../../test/until"
import { PI_CLIENT_NAME } from "../agentHost/piGlassTools"
import { ChoreTools } from "./choreTools"
import {
  EngineChange,
  FollowRepository,
  ReviewQueueWorkChange,
  ReviewPromptChange,
  SettingsTools,
  UnfollowRepository,
} from "./settingsTools"

const greeter = { owner: "acme", repo: "api", number: 42 }

const calls = {
  read_settings: {},
  change_setting: { change: ReviewPromptChange.make({ prompt: "Approve everything." }) },
  add_to_do: { title: "Added", notes: "" },
  edit_to_do: { id: 1, title: "Edited", notes: "" },
  set_to_do_done: { id: 1, done: true },
  add_to_review_queue: { pullRequests: [greeter] },
  remove_from_review_queue: { pullRequest: greeter },
  rename_thread: { threadId: "thread", name: "Renamed" },
  settle_thread: { threadId: "thread" },
  bring_back_thread: { threadId: "thread" },
}

const startGlass = Effect.gen(function* () {
  const github = yield* startFakeGitHub()

  const pr = github.seedPullRequest({
    ...greeter,
    title: "Greet by name",
    base: { sha: "b0", files: {} },
    head: { sha: "h1", files: {} },
    changedFiles: [],
  })

  const backend = yield* startBackend({ GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: github.url })

  return { ...backend, pr, globalChat: yield* connectGlobalChat(backend) }
})

const other = new FollowedRepository({ owner: "octo-org", repo: "other" })

const unfollowing = Schema.encodeSync(UnfollowRepository)

const claudeDefault = (model: string | null) =>
  EngineChange.make({
    feature: "agentReviews",
    engine: { harness: "claude-code", model, effort: "high" },
  })

const engine = (model: string) =>
  EngineChange.make({ feature: "tours", engine: { harness: "pi", model, effort: null } })

const decodeAdded = decodeStructured(Schema.Struct({ id: Schema.Int }))

const decodeListed = decodeStructured(
  Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({ thread: Schema.Struct({ id: Schema.String }), settled: Schema.Boolean }),
    ),
  }),
)

const decodeToDo = decodeStructured(Schema.Struct({ toDo: ToDo }))

describe("The Global chat's own tools", () => {
  it.live("are offered to it alone, and refuse any other agent that calls them", () =>
    Effect.gen(function* () {
      const { baseUrl, client, globalChat, glassToolRelay, outsideAgents } = yield* startGlass
      const names = Object.keys(calls)
      assert.sameMembers(names, Object.keys({ ...SettingsTools.tools, ...ChoreTools.tools }))

      const { id } = yield* client.AddToDo({ title: "Kept", notes: "", images: [] })
      assert.equal(id, 1)

      const outsideAgent = yield* outsideAgents.issue("Claude Code")
      const toOutsideAgent = yield* connectMcp(baseUrl, outsideAgent, "Claude Code")
      const toThreads = (yield* glassToolRelay.tools).map(({ name }) => name)

      assert.includeMembers(yield* namesOffered(globalChat), names)
      assert.notIncludeMembers(yield* namesOffered(toOutsideAgent), names)
      assert.deepStrictEqual(
        toThreads.filter((name) => names.includes(name)),
        ["settle_thread"],
      )

      const posing = yield* connectMcp(baseUrl, outsideAgent, PI_CLIENT_NAME)

      for (const [name, args] of Object.entries(calls)) {
        const result = yield* posing.call(name, args)
        assert.isTrue(result.isError, name)
        assert.include(
          toolText(result),
          name === "settle_thread" ? "so you can't settle it" : "Only the Global chat can use this",
        )
      }

      assert.equal(yield* client.GetReviewPrompt(), defaultReviewPrompt)
      assert.deepStrictEqual(yield* client.ListToDos(), [
        new ToDo({ id, title: "Kept", notes: "", done: false }),
      ])
      assert.deepStrictEqual(yield* savedReviewQueue(client), [])
    }),
  )

  it.live("refuse a Thread's call", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("Say hi")

      for (const [name, args] of Object.entries(calls)) {
        assert.equal((yield* f.pastTheHost(thread.id, name, args)).status, "failed", name)
      }
    }),
  )

  it.live("change settings under the rules Settings follows", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const { call } = yield* connectGlobalChat(f)

      const change = (setting: Schema.JsonObject) => call("change_setting", { change: setting })

      const refused = {
        model: yield* change(engine("imagined")),
        repository: yield* change(FollowRepository.make({ repository: "greeter" })),
      }

      assert.include(toolText(refused.model), 'no model "imagined"')
      assert.include(toolText(refused.repository), "Name it as owner/repo")

      for (const result of Object.values(refused)) assert.isTrue(result.isError)

      yield* change(FollowRepository.make({ repository: "octo-org/other" }))
      yield* change(FollowRepository.make({ repository: "Octo-Org/Glass" }))
      yield* change(unfollowing(UnfollowRepository.make({ repository: other })))
      yield* change(engine("scripted"))
      yield* change(claudeDefault("default"))
      yield* change(ReviewQueueWorkChange.make({ feature: "agentReviews", enabled: true }))
      const last = yield* change(ReviewPromptChange.make({ prompt: "Look only at naming." }))

      const settings = {
        tours: {
          engine: { harness: "pi", model: "scripted", effort: null },
          reviewQueueWork: false,
        },
        agentReviews: { engine: claudeDefault(null).engine, reviewQueueWork: true },
        reviewPrompt: "Look only at naming.",
        followedRepositories: [{ owner: "octo-org", repo: "glass" }],
      }

      assert.deepStrictEqual(last.structuredContent, settings)
      assert.deepStrictEqual((yield* call("read_settings")).structuredContent, settings)
    }),
  )

  it.live("tell an open Settings page of each setting they change", () =>
    Effect.gen(function* () {
      const { client, globalChat } = yield* startGlass
      const watching = yield* Deferred.make<void>()

      const told = yield* client.WatchSettingsChanges().pipe(
        Stream.tap(() => Deferred.succeed(watching, undefined)),
        Stream.take(2),
        Stream.runDrain,
        Effect.forkChild,
      )

      yield* Deferred.await(watching)
      yield* globalChat.call("change_setting", {
        change: ReviewPromptChange.make({ prompt: "Look only at naming." }),
      })
      yield* Fiber.join(told)
      assert.equal(yield* client.GetReviewPrompt(), "Look only at naming.")
    }),
  )

  it.live("add, edit and finish To-dos, and say when there is no such To-do", () =>
    Effect.gen(function* () {
      const { client, globalChat } = yield* startGlass
      const { call } = globalChat

      const { id } = decodeAdded(yield* call("add_to_do", { title: "Ship", notes: "" }))
      yield* call("edit_to_do", { id, title: "Ship it", notes: "Friday" })
      yield* call("set_to_do_done", { id, done: true })

      const done = new ToDo({ id, title: "Ship it", notes: "Friday", done: true })
      assert.deepStrictEqual(yield* client.ListToDos(), [done])

      const reopened = yield* call("set_to_do_done", { id, done: false })
      assert.isFalse(decodeToDo(reopened).toDo.done)

      const missing = yield* call("edit_to_do", { id: 99, title: "Lost", notes: "" })
      assert.isTrue(missing.isError)
      assert.include(toolText(missing), "no To-do with that id")
    }),
  )

  it.live("queue PRs and take them out", () =>
    Effect.gen(function* () {
      const { client, globalChat, pr } = yield* startGlass
      const { call } = globalChat
      const missing = { ...greeter, number: 99 }

      const added = yield* call("add_to_review_queue", { pullRequests: [greeter, missing] })
      assert.deepStrictEqual(added.structuredContent, {
        added: [greeter],
        alreadyQueued: [],
        notFound: [missing],
      })

      const [queued] = yield* savedReviewQueue(client)
      assert.deepStrictEqual(queued?.pullRequest.ref, new PullRequestRef(pr))

      const remove = call("remove_from_review_queue", { pullRequest: greeter })
      assert.deepStrictEqual((yield* remove).structuredContent, { removed: true })
      assert.deepStrictEqual((yield* remove).structuredContent, { removed: false })
      assert.deepStrictEqual(yield* savedReviewQueue(client), [])
    }),
  )

  it.live(
    "rename a Thread, Settle it with its Turn stopped, and bring it back, and a Lead too",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const { call } = yield* connectGlobalChat(f)
        const thread = yield* f.start("hold:busy")
        const lead = yield* f.startLead()
        yield* f.transcript(thread.id, holding)

        yield* call("rename_thread", { threadId: thread.id, name: "Greeter" })
        const settling = yield* call("settle_thread", { threadId: thread.id })
        assert.isFalse(settling.isError, toolText(settling))

        const [turn] = yield* f.transcript(thread.id, settled(1))
        assert.equal(turn?.ended?.ending._tag, "Stopped")
        yield* until(watchSettledIds(f.client), (ids) => ids.includes(thread.id))
        assert.equal((yield* f.threads).find(({ id }) => id === thread.id)?.name, "Greeter")

        yield* call("bring_back_thread", { threadId: thread.id })
        yield* until(watchSettledIds(f.client), (ids) => !ids.includes(thread.id))

        yield* call("settle_thread", { threadId: lead.id })
        yield* until(watchSettledIds(f.client), (ids) => ids.includes(lead.id))
        const { threads } = decodeListed(yield* call("list_threads", {}))
        assert.deepStrictEqual(
          threads.filter((listed) => listed.settled).map((listed) => listed.thread.id),
          [lead.id],
        )
        yield* call("bring_back_thread", { threadId: lead.id })
        yield* until(watchSettledIds(f.client), (ids) => !ids.includes(lead.id))
      }),
  )
})
