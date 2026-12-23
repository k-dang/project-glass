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
  listValues,
} from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import {
  calledBy,
  callsIn,
  callsSettled,
  createdIn,
  decodeCall,
  glassCall,
  threadsFixture,
  threadsWithGit,
  holding,
  repository,
  scriptedHost,
  settled,
  threadEventsTold,
} from "../../test/threadsFixture"
import { emptyCheckouts } from "../../test/scriptedCheckouts"
import { type FakeGitHub, startFakeGitHub } from "../../test/fakeGitHub"
import { VIEWER } from "../../test/fakePullRequest"
import { type Backend, isolatedHome, restartableBackend } from "../../test/harness"
import { connectMcp, decodeStructured, toolText } from "../../test/mcpClient"
import { scriptedReviews } from "../../test/scriptedReviews"
import { until } from "../../test/until"
import { StartedItem } from "../StartedWork"

const caller = GlobalChatCaller.make({
  globalChatId: "global-chat",
  sessionId: "global-session",
})

const startGlass = Effect.fnUntraced(function* (fixture: typeof threadsFixture = threadsFixture) {
  const f = yield* fixture

  const { call } = yield* connectMcp(f.baseUrl, yield* f.mcpCredentials.issue(caller))

  return { ...f, call }
})

const onThisDevice = (message: string) => ({
  repository: { owner: repository.owner, repo: repository.repo },
  baseBranch: "main",
  place: localPlace,
  harness: "pi",
  model: null,
  effort: null,
  message,
})

const decodeCreated = decodeStructured(Schema.Struct({ thread: Thread }))

const decodeStarted = decodeStructured(Schema.Struct({ items: Schema.Array(StartedItem) }))

const decodeActivity = decodeStructured(
  Schema.Struct({ turns: Schema.Array(Schema.Struct({ activity: Schema.Array(Schema.String) })) }),
)

describe("Glass's Thread tools over MCP", () => {
  it.live(
    "uses the harness default for its listed model id and ignores a request to make a Lead",
    () =>
      Effect.gen(function* () {
        const f = yield* startGlass()

        const result = yield* f.call("create_thread", {
          ...onThisDevice("Investigate"),
          place: SandboxPlace.make({ providerId: "fake" }),
          harness: "claude-code",
          model: "default",
          lead: { name: "Greeter" },
        })

        const { thread } = decodeCreated(result)
        assert.isNull(thread.model)
        assert.isNull(thread.lead)
      }),
  )

  it.live(
    "lists where a Thread can work and the choices each place offers, refusing a Thread outside them",
    () =>
      Effect.gen(function* () {
        const f = yield* startGlass(threadsWithGit)

        const unlinked = yield* f.call("create_thread", onThisDevice("Investigate"))

        yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

        const places = yield* f.call("list_thread_places")

        const options = yield* f.call("list_thread_options", {
          place: localPlace,
          repository: { owner: repository.owner, repo: repository.repo },
          harness: "pi",
        })

        const model = yield* f.call("create_thread", {
          ...onThisDevice("Investigate"),
          model: "imagined",
        })

        const effort = yield* f.call("create_thread", {
          ...onThisDevice("Investigate"),
          model: "scripted",
          effort: "high",
        })

        const effortOnDefaultModel = yield* f.call("create_thread", {
          ...onThisDevice("Investigate"),
          effort: "high",
        })

        assert.isTrue(unlinked.isError)
        assert.include(toolText(unlinked), "Link a Local checkout of glass-demo/greeter first.")
        assert.deepStrictEqual(places.structuredContent, {
          local: {
            harnesses: ["claude-code", "pi", "codex"],
            localCheckouts: [
              { repository: { owner: "glass-demo", repo: "greeter" }, path: f.clone.checkout },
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
        assert.include(toolText(model), "list_thread_options")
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

  it.live("keeps the end of a long reply in the transcript it reads", () =>
    Effect.gen(function* () {
      const f = yield* startGlass()
      const thread = yield* f.start(`${"Long answer. ".repeat(500)}Seed the fixtures first.`)
      yield* f.transcript(thread.id, settled(1))

      const read = yield* f.call("read_thread_transcript", { threadId: thread.id, turns: 1 })

      const [turn] = decodeActivity(read).turns
      const reply = turn!.activity.find((text) => text.startsWith("Reply to: "))!
      assert.include(reply, "(cut short)")
      assert.isTrue(reply.endsWith("Seed the fixtures first."))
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

type Client = Backend["client"]

const seedGreeting = (github: FakeGitHub, client: Client) => {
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
    until(client.WatchAgentReview({ pullRequest: new PullRequestRef(pullRequest) }), arrived)

  return { pr, pullRequest, revision: { base: pr.base.sha, head: pr.head.sha }, review }
}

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

  const { call } = yield* connectMcp(backend.baseUrl, yield* backend.mcpCredentials.issue(caller))

  return { ...backend, ...seedGreeting(github, backend.client), reviews, call }
})

const decodeReview = decodeStructured(AgentReviewState)

describe("Glass's Agent review tools over MCP", () => {
  it.live(
    "starts an Agent review and reads it once written, listing it as finished, then as cancelled once a re-review is cancelled",
    () =>
      Effect.gen(function* () {
        const f = yield* startReviewing

        const start = f.call("start_agent_review", {
          pullRequest: f.pullRequest,
          revision: f.revision,
        })

        const listed = f
          .call("list_started_work")
          .pipe(
            Effect.map((result) =>
              decodeStarted(result).items.map((item) => [
                Predicate.isTagged(item, "AgentReview") && item.pullRequest,
                item.state,
              ]),
            ),
          )

        yield* f.reviews.hold
        const started = yield* start

        assert.equal(decodeReview(started).job.status, "reviewing")
        yield* f.reviews.release({ submit: [answer] })
        yield* f.review(({ review }) => review !== null)

        const read = yield* f.call("read_agent_review", { pullRequest: f.pullRequest })

        const written = decodeReview(read)
        assert.equal(written.job.status, "finished")
        assert.equal(written.review?.markdown, markdown)
        assert.equal(written.review?.revision.head, f.revision.head)
        assert.deepStrictEqual(yield* listed, [[new PullRequestRef(f.pullRequest), "finished"]])

        yield* f.reviews.hold
        yield* start
        yield* f.review(({ job }) => job.status === "reviewing")
        yield* f.client.CancelAgentReview({ pullRequest: new PullRequestRef(f.pullRequest) })
        yield* f.review(({ review, job }) => review !== null && job.status === "cancelled")
        assert.deepStrictEqual(yield* listed, [[new PullRequestRef(f.pullRequest), "cancelled"]])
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

const reviewingFromThreads = Effect.gen(function* () {
  const f = yield* threadsFixture
  yield* f.reviews.script({ submit: [answer] })
  const { pullRequest, revision, review } = seedGreeting(f.github, f.client)
  const startReview = glassCall("start_agent_review", { pullRequest, revision })

  return { ...f, review, startReview }
})

describe("Glass's Thread tools called by a Thread", () => {
  it.live("tells a Thread when a Thread its agent created waits on a Permission request", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const parent = yield* f.start(glassCall("create_thread", onThisDevice("Say hi")))

      yield* f.transcript(parent.id, settled(2))
      const [child] = (yield* f.threads).filter(({ id }) => id !== parent.id)
      yield* f.send(child!.id, "Please ask permission")

      const [, , update] = yield* f.transcript(parent.id, settled(3))

      assert.deepStrictEqual(threadEventsTold(update === undefined ? [] : [update]), [
        [child!.id, "ThreadWaiting"],
      ])
    }),
  )

  it.live("gives a Thread it creates its own Permission mode, never one asking less", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const claude = { ...onThisDevice("Investigate"), harness: "claude-code" }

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
      yield* f.send(parent.id, glassCall("create_thread", onThisDevice("Investigate")))
      const [local, inSandbox, pi] = callsIn(yield* f.transcript(parent.id, callsSettled(3)))

      assert.equal(createdIn(local).permissionMode, "default")
      assert.deepStrictEqual(calledBy(inSandbox), {
        status: "failed",
        text: "A Thread in a Sandbox would ask the user less than you do, so you can't create one there. Create it on this device instead, or ask the user to.",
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

        const parent = yield* f.start(glassCall("create_thread", onThisDevice("Investigate")), {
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
        threadId: thread.id,
        message: glassCall("list_started_work", {}),
        images: [],
        feedback: [],
      })
      const [, listed] = yield* f.transcript(thread.id, settled(2), relaunched)

      assert.deepStrictEqual(calledBy(listed), {
        status: "done",
        text: JSON.stringify({ items: [] }),
      })
    }),
  )
})

const decodeThreads = decodeCall(
  Schema.Struct({ threads: Schema.Array(Schema.Struct({ thread: Thread })) }),
)

describe("An Agent review started by a Thread", () => {
  it.live(
    "is refused to a Thread in a Sandbox or one that asks the user, and starts for one that never asks, keeping its own Thread unlisted",
    () =>
      Effect.gen(function* () {
        const f = yield* reviewingFromThreads

        const sandboxed = yield* f.startSandbox(f.startReview)

        const asking = yield* f.start(f.startReview, {
          harness: "claude-code",
          model: null,
          effort: null,
          permissionMode: "auto",
        })

        const [fromSandbox] = callsIn(yield* f.transcript(sandboxed.id, callsSettled(1)))
        const [fromAsking] = callsIn(yield* f.transcript(asking.id, callsSettled(1)))

        assert.deepStrictEqual(
          [calledBy(fromSandbox), calledBy(fromAsking)],
          [
            {
              status: "failed",
              text: "An Agent review runs on this device, so a Thread in a Sandbox can't start one. Ask the user to.",
            },
            {
              status: "failed",
              text: "An Agent review asks the user less than you do, so you can't start one. Ask the user to.",
            },
          ],
        )
        assert.equal((yield* f.review(() => true)).job.status, "idle")

        const thread = yield* f.start(f.startReview)
        const [started] = callsIn(yield* f.transcript(thread.id, callsSettled(1)))

        assert.equal(calledBy(started).status, "done", calledBy(started).text)
        assert.equal((yield* f.review(({ review }) => review !== null)).review?.markdown, markdown)

        yield* f.send(thread.id, glassCall("list_threads", {}))
        const [, listed] = callsIn(yield* f.transcript(thread.id, callsSettled(2)))

        assert.sameMembers(
          decodeThreads(calledBy(listed)).threads.map(({ thread: { id } }) => id),
          [thread.id, asking.id, sandboxed.id],
        )
      }),
  )
})

const promptOf = (turn: Turn | undefined) =>
  turn?.parts
    .flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : []))
    .find((text) => text.includes("<glass_mandate>")) ?? ""

const fileAnIssue = glassCall("file_issue", {
  title: "Say hi",
  description: "Greet the user.",
})

describe("A Lead", () => {
  it.live("reads its Mandate at the start of every Turn, an edited one from the next", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting and its tests.")
      assert.deepStrictEqual(yield* f.transcript(lead.id, settled(0)), [])
      yield* f.send(lead.id, "Say hello")
      yield* f.transcript(lead.id, settled(1))

      yield* f.client.ChangeLead({ threadId: lead.id, lead: { mark: "anchor" } })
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
        (yield* f.threads).map((listed) => [listed.name, listed.lead?.mark]),
        [["Greeter", "anchor"]],
      )
    }),
  )

  it.live("is named as the starter of the Threads it creates, as they are of their own", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const nested = glassCall("create_thread", onThisDevice("Say hi"))

      const lead = yield* f.startLead("The greeting.")
      yield* f.send(lead.id, fileAnIssue)
      yield* f.transcript(lead.id, callsSettled(1))
      yield* f.send(lead.id, glassCall("create_thread", { ...onThisDevice(nested), issue: 1 }))

      const [, created] = callsIn(yield* f.transcript(lead.id, callsSettled(2)))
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

  it.live("ends its Subscriptions and Issues once retired, while its Threads stay", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const lead = yield* f.startLead("The greeting.")
      yield* f.send(lead.id, fileAnIssue)
      yield* f.transcript(lead.id, callsSettled(1))
      yield* f.send(lead.id, glassCall("create_thread", { ...onThisDevice("Say hi"), issue: 1 }))

      const child = createdIn(callsIn(yield* f.transcript(lead.id, callsSettled(2)))[1])

      const subscriptions = until(f.client.WatchSubscriptions({ subscriber: lead.id }))

      const issues = (arrived: (issues: ReadonlyArray<unknown>) => boolean) =>
        until(f.client.WatchIssues().pipe(listValues), arrived)

      assert.lengthOf(yield* subscriptions, 1)
      yield* issues((filed) => filed.length === 1)
      yield* f.client.RemoveThread({ threadId: lead.id })

      assert.deepStrictEqual(yield* subscriptions, [])
      assert.deepStrictEqual(yield* issues(() => true), [])
      assert.deepStrictEqual(
        (yield* f.threads).map(({ id, startedBy }) => [id, startedBy]),
        [[child.id, lead.id]],
      )
    }),
  )
})
