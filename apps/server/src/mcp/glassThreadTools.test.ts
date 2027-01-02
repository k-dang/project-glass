import { assert, describe, it } from "@effect/vitest"
import { GlobalChatCaller } from "./McpCredentials"
import {
  Thread,
  AgentReviewState,
  isWaiting,
  PullRequestRef,
  localPlace,
  SandboxPlace,
  type Turn,
  threadLists,
} from "@glass/contracts"
import { DateTime, Effect, Predicate, Schema } from "effect"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import {
  calledBy,
  callsIn,
  callsSettled,
  createdIn,
  glassCall,
  hiddenFromScriptedAskUser,
  thisDevice,
  threadsFixture,
  threadsWithGit,
  holding,
  repository,
  scriptedHost,
  settled,
  threadEventsTold,
} from "../../test/threadsFixture"
import { emptyCheckouts } from "../../test/scriptedCheckouts"
import { startFakeGitHub } from "../../test/fakeGitHub"
import { VIEWER } from "../../test/fakePullRequest"
import { isolatedHome, restartableBackend } from "../../test/harness"
import { connectGlobalChat, connectMcp, decodeStructured, toolText } from "../../test/mcpClient"
import { scriptedReviews } from "../../test/scriptedReviews"
import { until } from "../../test/until"
import { PI_CLIENT_NAME } from "../agentHost/piGlassTools"
import { type StartedItem, StartedList } from "../StartedWork"

const caller = GlobalChatCaller.make({
  globalChatId: "global-chat",
  sessionId: "global-session",
})

const startGlass = Effect.fnUntraced(function* (fixture: typeof threadsFixture = threadsFixture) {
  const f = yield* fixture

  const { call } = yield* connectGlobalChat(f)

  return { ...f, call }
})

const decodeCreated = decodeStructured(Schema.Struct({ thread: Thread }))

const decodeStarted = decodeStructured(StartedList)

const decodeActivity = decodeStructured(
  Schema.Struct({
    turns: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        endedAt: Schema.NullOr(Schema.String),
        activity: Schema.Array(Schema.String),
      }),
    ),
  }),
)

const decodePage = decodeStructured(
  Schema.Struct({
    turns: Schema.Array(Schema.Struct({ id: Schema.String, message: Schema.String })),
    earlierTurns: Schema.Int,
  }),
)

describe("Glass's Thread tools over MCP", () => {
  it.live("uses the harness default for its listed model id", () =>
    Effect.gen(function* () {
      const f = yield* startGlass()

      const result = yield* f.call("create_thread", {
        ...thisDevice("Investigate"),
        place: SandboxPlace.make({ providerId: "fake" }),
        harness: "claude-code",
        model: "default",
      })

      const { thread } = decodeCreated(result)
      assert.isNull(thread.model)
    }),
  )

  it.live("refuses a call with an unknown argument, naming it, and does nothing", () =>
    Effect.gen(function* () {
      const f = yield* startGlass()

      const result = yield* f.call("create_thread", {
        ...thisDevice("Investigate"),
        place: SandboxPlace.make({ providerId: "fake" }),
        harness: "claude-code",
        lead: { name: "Greeter" },
      })

      assert.isTrue(result.isError)
      assert.include(toolText(result), 'at ["lead"]')
      assert.deepStrictEqual(yield* f.threads, [])
    }),
  )

  it.live(
    "lists where a Thread can work and the choices each place offers, refusing a Thread outside them",
    () =>
      Effect.gen(function* () {
        const f = yield* startGlass(threadsWithGit)

        const unlinked = yield* f.call("create_thread", thisDevice("Investigate"))

        yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

        const places = yield* f.call("list_thread_places")

        const options = yield* f.call("list_thread_options", {
          place: localPlace,
          repository: { owner: repository.owner, repo: repository.repo },
          harness: "pi",
        })

        const model = yield* f.call("create_thread", {
          ...thisDevice("Investigate"),
          model: "imagined",
        })

        const effort = yield* f.call("create_thread", {
          ...thisDevice("Investigate"),
          model: "scripted",
          effort: "high",
        })

        const effortOnDefaultModel = yield* f.call("create_thread", {
          ...thisDevice("Investigate"),
          effort: "high",
        })

        assert.isTrue(unlinked.isError)
        assert.include(toolText(unlinked), "Link a Local checkout of glass-demo/greeter first.")
        assert.deepStrictEqual(places.structuredContent, {
          local: {
            harnesses: ["claude-code", "pi", "codex"],
            localCheckouts: [
              {
                repository: { owner: "glass-demo", repo: "greeter" },
                path: f.clone.checkout,
              },
            ],
          },
          sandboxProviders: [
            { id: "fake", name: "Fake Sandboxes", harnesses: ["claude-code", "pi"] },
          ],
          followedRepositories: [],
        })
        assert.deepStrictEqual(options.structuredContent, {
          defaultBranch: "main",
          branches: ["develop", "main"],
          models: {
            defaultModel: null,
            models: [{ id: "scripted", name: "Scripted", efforts: [] }],
          },
        })
        assert.isTrue(model.isError)
        assert.include(toolText(model), "Choose from: scripted.")
        assert.isTrue(effort.isError)
        assert.include(toolText(effort), "Effort")
        assert.isTrue(effortOnDefaultModel.isError)
        assert.include(toolText(effortOnDefaultModel), "Effort")
        assert.deepStrictEqual(yield* f.threads, [])
      }),
  )

  it.live(
    "queues a message for a busy Thread and starts a Turn for an idle one, saying which",
    () =>
      Effect.gen(function* () {
        const f = yield* startGlass()
        const thread = yield* f.start("hold:first")
        yield* f.transcript(thread.id, holding)

        const queued = yield* f.call("send_thread_message", {
          threadId: thread.id,
          message: "Next",
        })

        assert.deepStrictEqual(queued.structuredContent, { delivery: "queued" })
        yield* f.release("first")
        yield* f.transcript(thread.id, settled(2))

        const started = yield* f.call("send_thread_message", {
          threadId: thread.id,
          message: "Last",
        })

        assert.deepStrictEqual(started.structuredContent, { delivery: "started" })
        const turns = yield* f.transcript(thread.id, settled(3))
        assert.deepStrictEqual(
          turns.map(({ message }) => message),
          ["hold:first", "Next", "Last"],
        )
      }),
  )

  it.live(
    "lists a Thread it messaged as finished once stopped, though a message stays queued",
    () =>
      Effect.gen(function* () {
        const f = yield* startGlass()
        const thread = yield* f.start("hold:first")
        yield* f.transcript(thread.id, holding)
        yield* f.call("send_thread_message", {
          threadId: thread.id,
          message: "Next",
        })

        yield* f.client.StopTurn({ threadId: thread.id })
        yield* f.transcript(thread.id, settled(1))

        const listed = yield* f.call("list_started_work")

        assert.deepStrictEqual(
          decodeStarted(listed).items.map(({ state }) => state),
          ["finished"],
        )
      }),
  )

  it.live("reads long text whole on its own, and cut short among other Turns", () =>
    Effect.gen(function* () {
      const f = yield* startGlass()
      const message = `${"Long answer. ".repeat(500)}Seed the fixtures first.`
      const thread = yield* f.start(message)
      yield* f.transcript(thread.id, settled(1))

      const replyAmong = (turns: number) =>
        f
          .call("read_thread_transcript", { threadId: thread.id, turns })
          .pipe(
            Effect.map((read) =>
              decodeActivity(read).turns[0]!.activity.find((text) => text.startsWith("Reply to: ")),
            ),
          )

      const messageAmong = (turns: number) =>
        f
          .call("read_thread_transcript", { threadId: thread.id, turns })
          .pipe(Effect.map((read) => decodePage(read).turns[0]!.message))

      assert.strictEqual(yield* replyAmong(1), `Reply to: ${message}`)
      assert.strictEqual(yield* messageAmong(1), message)
      assert.include(yield* messageAmong(2), "(cut short)")

      const cut = yield* replyAmong(2)
      assert.include(cut, "(cut short)")
      assert.isTrue(cut?.endsWith("Seed the fixtures first."))

      yield* f.call("send_thread_message", { threadId: thread.id, message: "Next" })
      const [finished] = yield* f.transcript(thread.id, settled(2))

      const readOne = (before?: string) =>
        f
          .call("read_thread_transcript", {
            threadId: thread.id,
            turns: 1,
            ...(before !== undefined && { before }),
          })
          .pipe(Effect.map((read) => decodeActivity(read).turns[0]!))

      const newer = yield* readOne()
      const reported = yield* readOne(newer.id)
      assert.strictEqual(reported.endedAt, DateTime.formatIso(finished!.ended!.at))
      assert.include(reported.activity, `Reply to: ${message}`)
    }),
  )

  it.live("pages back through a transcript from the first Turn it read", () =>
    Effect.gen(function* () {
      const f = yield* startGlass()
      const thread = yield* f.start("First")
      yield* f.transcript(thread.id, settled(1))

      for (const [index, message] of ["Second", "Third"].entries()) {
        yield* f.call("send_thread_message", { threadId: thread.id, message })
        yield* f.transcript(thread.id, settled(index + 2))
      }

      const read = (before?: string) =>
        f.call("read_thread_transcript", {
          threadId: thread.id,
          turns: 2,
          ...(before !== undefined && { before }),
        })

      const latest = decodePage(yield* read())
      const earlier = decodePage(yield* read(latest.turns[0]!.id))

      assert.deepStrictEqual(
        [latest, earlier].map(({ turns, earlierTurns }) => [
          turns.map(({ message }) => message),
          earlierTurns,
        ]),
        [
          [["Second", "Third"], 1],
          [["First"], 0],
        ],
      )

      const unknown = yield* read("no-such-turn")
      assert.isTrue(unknown.isError)
      assert.include(toolText(unknown), "no Turns before that one")
    }),
  )

  it.live("refuses a message while the Thread waits for the user's answer", () =>
    Effect.gen(function* () {
      const f = yield* startGlass()
      const thread = yield* f.start("Please ask permission")
      yield* f.transcript(thread.id, (turns) => turns.some(({ parts }) => parts.some(isWaiting)))

      const result = yield* f.call("send_thread_message", {
        threadId: thread.id,
        message: "Next",
      })

      assert.isTrue(result.isError)
      assert.include(toolText(result), "waiting for the user")
    }),
  )
})

const markdown = "**The greeting takes a name.** Nothing blocks it."

const answer = { markdown, hotspots: [], lowAttention: [] }

const startReviewing = Effect.gen(function* () {
  const github = yield* startFakeGitHub()
  const home = yield* isolatedHome
  const gates = join(home, "gates")
  mkdirSync(gates)
  vi.stubEnv("GLASS_SCRIPTED_GATES", gates)
  const reviews = scriptedReviews(gates)
  yield* reviews.script({ submit: [answer] })

  const backend = yield* restartableBackend(
    {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_AGENT_HOST_BUNDLE: scriptedHost,
    },
    home,
    { checkouts: emptyCheckouts },
  )

  const { call } = yield* connectMcp(
    backend.baseUrl,
    yield* backend.mcpCredentials.issue(caller),
    PI_CLIENT_NAME,
  )

  const pr = github.seedPullRequest({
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

  const pullRequest = { owner: pr.owner, repo: pr.repo, number: pr.number }

  const review = (arrived: (state: AgentReviewState) => boolean) =>
    until(
      backend.client.WatchAgentReview({ pullRequest: new PullRequestRef(pullRequest) }),
      arrived,
    )

  return {
    ...backend,
    pr,
    pullRequest,
    revision: { base: pr.base.sha, head: pr.head.sha },
    review,
    reviews,
    call,
  }
})

const decodeReview = decodeStructured(AgentReviewState)

describe("Glass's Agent review tools over MCP", () => {
  it.live(
    "starts an Agent review and reads it once written, keeping its Thread unlisted and listing it as started work until it ends, then with the settled work",
    () =>
      Effect.gen(function* () {
        const f = yield* startReviewing

        const start = f.call("start_agent_review", {
          pullRequest: f.pullRequest,
          revision: f.revision,
        })

        const listed = (args: Schema.JsonObject = {}) =>
          f.call("list_started_work", args).pipe(
            Effect.map(decodeStarted),
            Effect.map(({ items, moreSettled }) => ({
              items: items.map((item) => [
                Predicate.isTagged(item, "AgentReview") && item.pullRequest,
                item.state,
              ]),
              moreSettled,
            })),
          )

        const only = (state: (typeof StartedItem.Type)["state"]) => ({
          items: [[new PullRequestRef(f.pullRequest), state]],
          moreSettled: 0,
        })

        yield* f.reviews.hold
        const started = yield* start

        assert.equal(decodeReview(started).job.status, "reviewing")
        assert.deepStrictEqual(yield* listed(), only("running"))
        yield* f.reviews.release({ submit: [answer] })
        yield* f.review(({ review }) => review !== null)

        const read = yield* f.call("read_agent_review", { pullRequest: f.pullRequest })

        const written = decodeReview(read)
        assert.equal(written.job.status, "finished")
        assert.equal(written.review?.markdown, markdown)
        assert.equal(written.review?.revision.head, f.revision.head)
        assert.deepStrictEqual(yield* listed(), { items: [], moreSettled: 1 })
        assert.deepStrictEqual(yield* listed({ settled: true }), only("finished"))
        assert.deepStrictEqual((yield* f.call("list_threads")).structuredContent, { threads: [] })

        yield* f.reviews.hold
        yield* start
        yield* f.review(({ job }) => job.status === "reviewing")
        yield* f.client.CancelAgentReview({ pullRequest: new PullRequestRef(f.pullRequest) })
        yield* f.review(({ review, job }) => review !== null && job.status === "cancelled")
        assert.deepStrictEqual(yield* listed({ settled: true }), only("cancelled"))
      }),
  )

  it.live("reads why an Agent review of a stale Revision failed", () =>
    Effect.gen(function* () {
      const f = yield* startReviewing
      const { revision } = f
      f.pr.push({ head: { sha: "h2", files: { "greet.ts": "hello again\n" } } })

      yield* f.call("start_agent_review", { pullRequest: f.pullRequest, revision })
      yield* f.review(({ job }) => job.status === "failed")

      const { job } = decodeReview(
        yield* f.call("read_agent_review", { pullRequest: f.pullRequest }),
      )

      assert.equal(job.status === "failed" && job.reason.reason, "stale-revision")
    }),
  )
})

describe("Glass's Thread tools called by a Thread", () => {
  it.live("tells a Thread when a Thread its agent created waits on a Permission request", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const parent = yield* f.start(
        hiddenFromScriptedAskUser(
          glassCall("create_thread", {
            ...thisDevice("Please ask permission"),
            tellMeWhenDone: true,
          }),
        ),
      )

      const [, update] = yield* f.transcript(parent.id, settled(2))
      const [child] = (yield* f.threads).filter(({ id }) => id !== parent.id)

      assert.deepStrictEqual(threadEventsTold(update === undefined ? [] : [update]), [
        [child!.id, "ThreadWaiting"],
      ])
    }),
  )

  it.live("gives a Thread it creates its own Permission mode, never one asking less", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const claude = { ...thisDevice("Investigate"), harness: "claude-code" }

      const parent = yield* f.start(glassCall("create_thread", claude), {
        harness: "claude-code",
        model: null,
        effort: null,
        permissionMode: "default",
      })

      yield* f.transcript(parent.id, callsSettled(1))
      yield* f.send(
        parent.id,
        glassCall("create_thread", {
          ...claude,
          place: SandboxPlace.make({ providerId: "fake" }),
        }),
      )
      yield* f.transcript(parent.id, callsSettled(2))
      yield* f.send(parent.id, glassCall("create_thread", thisDevice("Investigate")))
      const [local, inSandbox, pi] = callsIn(yield* f.transcript(parent.id, callsSettled(3)))

      assert.equal(createdIn(local).permissionMode, "default")
      assert.deepStrictEqual(calledBy(inSandbox), {
        status: "failed",
        text: "Only a Thread on auto or bypass can create one in a Sandbox, since agents there never ask the user. Create it on this device instead, or ask the user to.",
      })
      assert.equal(createdIn(pi).permissionMode, "default")
      assert.equal((yield* f.threads).length, 3)
    }),
  )

  it.live(
    "steps an auto Thread's mode down for the pi Thread it creates, then can message it",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture

        const parent = yield* f.start(glassCall("create_thread", thisDevice("Investigate")), {
          harness: "claude-code",
          model: null,
          effort: null,
          permissionMode: "auto",
        })

        const [created] = callsIn(yield* f.transcript(parent.id, callsSettled(1)))
        const pi = createdIn(created)
        assert.equal(pi.permissionMode, "acceptEdits")

        const message = glassCall("send_thread_message", { threadId: pi.id, message: "Go on" })
        yield* f.send(parent.id, message)
        const [, sent] = callsIn(yield* f.transcript(parent.id, callsSettled(2)))
        assert.equal(calledBy(sent).status, "done", calledBy(sent).text)

        yield* f.client.ChangePermissionMode({
          threadId: pi.id,
          permissionMode: "bypassPermissions",
        })
        yield* f.send(parent.id, message)
        const [, , refused] = callsIn(yield* f.transcript(parent.id, callsSettled(3)))
        assert.include(calledBy(refused).text, "asks the user less than you do")
      }),
  )

  it.live("lets an auto Thread create and message a Thread in a Sandbox", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const parent = yield* f.start(
        glassCall("create_thread", {
          ...thisDevice("Investigate"),
          harness: "claude-code",
          place: SandboxPlace.make({ providerId: "fake" }),
        }),
        { harness: "claude-code", model: null, effort: null, permissionMode: "auto" },
      )

      const [created] = callsIn(yield* f.transcript(parent.id, callsSettled(1)))
      const sandboxed = createdIn(created)
      yield* f.send(
        parent.id,
        glassCall("send_thread_message", { threadId: sandboxed.id, message: "Go on" }),
      )
      const [, sent] = callsIn(yield* f.transcript(parent.id, callsSettled(2)))

      assert.equal(sandboxed.permissionMode, "bypassPermissions")
      assert.equal(calledBy(sent).status, "done", calledBy(sent).text)
    }),
  )

  it.live("refuses a message to itself", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("Say hello")
      yield* f.transcript(thread.id, settled(1))

      yield* f.send(
        thread.id,
        glassCall("send_thread_message", {
          threadId: thread.id,
          message: "Again",
        }),
      )
      const [, refused] = yield* f.transcript(thread.id, settled(2))

      assert.include(calledBy(refused).text, "can't send a message to itself")
    }),
  )

  it.live("a local Thread keeps Glass's tools after Glass relaunches", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("hold:x")
      yield* f.transcript(thread.id, holding)

      yield* f.quit
      const relaunched = yield* f.restart
      yield* f.release("x")
      yield* f.transcript(thread.id, settled(1), relaunched)

      yield* relaunched.SendMessage({
        messageId: crypto.randomUUID(),
        threadId: thread.id,
        message: glassCall("list_started_work", {}),
        images: [],
        feedback: [],
      })
      const [, listed] = yield* f.transcript(thread.id, settled(2), relaunched)

      assert.deepStrictEqual(calledBy(listed), {
        status: "done",
        text: JSON.stringify({ items: [], moreSettled: 0 }),
      })
    }),
  )
})

const promptOf = (turn: Turn | undefined) =>
  turn?.parts
    .flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : []))
    .find((text) => text.includes("<glass_mandate>")) ?? ""

describe("A Lead", () => {
  it.live("reads its Mandate at the start of every Turn, an edited one from the next", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting and its tests.")
      assert.deepStrictEqual(yield* f.transcript(lead.id, settled(0)), [])
      yield* f.send(lead.id, "Say hello")
      yield* f.transcript(lead.id, settled(1))

      yield* f.client.ChangeLead({ threadId: lead.id, change: { mark: "anchor" } })
      yield* f.client.ChangeLead({ threadId: lead.id, change: { color: "rose" } })
      yield* f.client.WriteNote({
        threadId: lead.id,
        name: "Mandate",
        text: "Only the greeting's wording.",
        version: 2,
      })
      yield* f.send(lead.id, "Again")
      const [first, second] = yield* f.transcript(lead.id, settled(2))

      assert.include(promptOf(first), "The greeting and its tests.")
      assert.include(promptOf(second), "Only the greeting's wording.")
      assert.notInclude(promptOf(second), "The greeting and its tests.")
      assert.deepStrictEqual(
        (yield* f.threads).map((listed) => [listed.name, listed.lead]),
        [["Greeter", { mark: "anchor", color: "rose" }]],
      )
    }),
  )

  it.live("is named as the starter of the Threads it creates, as they are of their own", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const nested = glassCall("create_thread", thisDevice("Say hi"))

      const lead = yield* f.startLead("The greeting.")
      yield* f.send(lead.id, glassCall("create_thread", thisDevice(nested)))

      const [created] = callsIn(yield* f.transcript(lead.id, callsSettled(1)))
      const child = createdIn(created)
      const [made] = callsIn(yield* f.transcript(child.id, callsSettled(1)))
      const grandchild = createdIn(made)
      const relaunched = yield* f.restart

      const listed = yield* until(relaunched.WatchThreads().pipe(threadLists))

      const starters = new Map(listed.map(({ id, startedBy }) => [id, startedBy]))
      assert.equal(starters.get(child.id), lead.id)
      assert.equal(starters.get(grandchild.id), child.id)
      assert.isNull(child.lead)
    }),
  )

  it.live("ends its Subscriptions once removed, while its Threads stay", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const lead = yield* f.startLead("The greeting.")
      yield* f.send(lead.id, glassCall("create_thread", thisDevice("Say hi")))

      const child = createdIn(callsIn(yield* f.transcript(lead.id, callsSettled(1)))[0])

      const subscriptions = until(f.client.WatchSubscriptions({ subscriber: lead.id }))

      assert.lengthOf(yield* subscriptions, 1)
      yield* f.client.RemoveThread({ threadId: lead.id })

      assert.deepStrictEqual(yield* subscriptions, [])
      assert.deepStrictEqual(
        (yield* f.threads).map(({ id, startedBy }) => [id, startedBy]),
        [[child.id, lead.id]],
      )
    }),
  )
})
