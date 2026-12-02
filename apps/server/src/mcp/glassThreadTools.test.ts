import { assert, describe, it } from "@effect/vitest"
import { GlobalChatCaller } from "./McpCredentials"
import {
  AllowRequest,
  AnswerQuestion,
  Thread,
  AgentReviewState,
  isWaiting,
  InboxItems,
  PullRequestRef,
  localPlace,
  SandboxPlace,
  type RequestAnswer,
  TurnDone,
  type Turn,
} from "@glass/contracts"
import { Effect, Option, Predicate, Schema, Stream } from "effect"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import {
  calledBy,
  callsIn,
  callsSettled,
  createdIn,
  type Fixture,
  glassCall,
  threadsFixture,
  threadsFixtureWith,
  holding,
  repository,
  scriptedHost,
  settled,
  threadEventsTold,
} from "../../test/threadsFixture"
import { type FakeGitHub, startFakeGitHub } from "../../test/fakeGitHub"
import { VIEWER } from "../../test/fakePullRequest"
import { isolatedHome, startBackend } from "../../test/harness"
import { eventually } from "../../test/eventually"
import { eventsTool } from "../../test/pullRequestUpdates"
import { connectMcp, toolText } from "../../test/mcpClient"
import { scriptedReviews } from "../../test/scriptedReviews"
import { StartedItem } from "../StartedWork"

const caller = GlobalChatCaller.make({
  globalChatId: "global-chat",
  sessionId: "global-session",
})

const startGlass = Effect.gen(function* () {
  const f = yield* threadsFixture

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

const decodeCreated = Schema.decodeUnknownSync(Schema.Struct({ thread: Thread }))

const decodeInboxItems = Schema.decodeUnknownSync(Schema.Struct({ items: InboxItems }))

const decodeStarted = Schema.decodeUnknownSync(Schema.Struct({ items: Schema.Array(StartedItem) }))

describe("Glass's Thread tools over MCP", () => {
  it.live("creates a Thread that appears in Threads and runs its first Turn", () =>
    Effect.gen(function* () {
      const f = yield* startGlass
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      const result = yield* f.call("create_thread", onThisDevice("Investigate the greeting"))

      assert.isFalse(result.isError, toolText(result))
      const { thread } = decodeCreated(result.structuredContent)
      assert.deepStrictEqual(
        (yield* f.threads).map(({ id }) => id),
        [thread.id],
      )

      const [turn] = yield* f.transcript(thread.id, settled(1))

      assert.equal(turn?.message, "Investigate the greeting")
      assert.deepStrictEqual(turn?.ended?.ending, TurnDone.make({}))
    }),
  )

  it.live("tells the Thread to link a Local checkout before a Thread on this device", () =>
    Effect.gen(function* () {
      const f = yield* startGlass

      const result = yield* f.call("create_thread", onThisDevice("Investigate"))

      assert.isTrue(result.isError)
      assert.include(toolText(result), "Link a Local checkout of glass-demo/greeter first.")
      assert.deepStrictEqual(yield* f.threads, [])
    }),
  )

  it.live("lists where a Thread can work and the choices each place offers", () =>
    Effect.gen(function* () {
      const f = yield* startGlass
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      const places = yield* f.call("list_thread_places")

      const options = yield* f.call("list_thread_options", {
        place: localPlace,
        repository: { owner: repository.owner, repo: repository.repo },
        harness: "pi",
      })

      assert.deepStrictEqual(places.structuredContent, {
        local: {
          harnesses: ["claude-code", "pi"],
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
    }),
  )

  it.live("refuses a model or Effort the place doesn't offer, creating no Thread", () =>
    Effect.gen(function* () {
      const f = yield* startGlass
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      const model = yield* f.call("create_thread", {
        ...onThisDevice("Investigate"),
        model: "imagined",
      })

      const effort = yield* f.call("create_thread", {
        ...onThisDevice("Investigate"),
        model: "scripted",
        effort: "high",
      })

      assert.isTrue(model.isError)
      assert.include(toolText(model), "list_thread_options")
      assert.isTrue(effort.isError)
      assert.include(toolText(effort), "Effort")
      assert.deepStrictEqual(yield* f.threads, [])
    }),
  )

  it.live(
    "queues a message for a busy Thread and starts a Turn for an idle one, saying which",
    () =>
      Effect.gen(function* () {
        const f = yield* startGlass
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
        const f = yield* startGlass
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
          decodeStarted(listed.structuredContent).items.map(({ state }) => state),
          ["finished"],
        )
      }),
  )

  it.live("refuses a message while the Thread waits for the user's answer", () =>
    Effect.gen(function* () {
      const f = yield* startGlass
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

  it.live("lists what needs the user, as the Inbox shows it", () =>
    Effect.gen(function* () {
      const f = yield* startGlass
      const thread = yield* f.start("Please ask permission")

      const shown = yield* f.client.WatchInbox().pipe(
        Stream.filter((items) => items.some((item) => Predicate.isTagged(item, "Thread"))),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      )

      const result = yield* f.call("list_inbox")

      assert.isFalse(result.isError, toolText(result))
      const { items } = decodeInboxItems(result.structuredContent)
      assert.deepStrictEqual(items, shown)
      assert.deepStrictEqual(
        items.map((item) => Predicate.isTagged(item, "Thread") && item.thread.id),
        [thread.id],
      )
    }),
  )
})

const markdown = "**The greeting takes a name.** Nothing blocks it."

type Client = Effect.Success<ReturnType<typeof startBackend>>["client"]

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

  const review = (until: (state: AgentReviewState) => boolean) =>
    client
      .WatchAgentReview({ pullRequest: new PullRequestRef(pullRequest) })
      .pipe(Stream.filter(until), Stream.runHead, Effect.map(Option.getOrThrow))

  return { pr, pullRequest, revision: { base: pr.base.sha, head: pr.head.sha }, review }
}

const answer = { markdown, hotspots: [], lowAttention: [] }

const startReviewing = Effect.gen(function* () {
  const github = yield* startFakeGitHub({ git: true })
  const home = yield* isolatedHome
  const gates = join(home, "gates")
  mkdirSync(gates)
  vi.stubEnv("GLASS_SCRIPTED_GATES", gates)
  const reviews = scriptedReviews(gates)
  yield* reviews.script({ submit: [answer] })

  const backend = yield* startBackend(
    {
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      GLASS_GIT_REMOTE: github.gitUrl,
      GLASS_AGENT_HOST_BUNDLE: scriptedHost,
    },
    home,
  )

  const { call } = yield* connectMcp(backend.baseUrl, yield* backend.mcpCredentials.issue(caller))

  return { ...backend, ...seedGreeting(github, backend.client), reviews, call }
})

const decodeReview = Schema.decodeUnknownSync(AgentReviewState)

describe("Glass's Agent review tools over MCP", () => {
  it.live("starts an Agent review, then reads it once written", () =>
    Effect.gen(function* () {
      const f = yield* startReviewing
      yield* f.reviews.hold

      const started = yield* f.call("start_agent_review", {
        pullRequest: f.pullRequest,
        revision: f.revision,
      })

      assert.isFalse(started.isError, toolText(started))
      assert.equal(decodeReview(started.structuredContent).job.status, "reviewing")
      yield* f.reviews.release({ submit: [answer] })
      yield* f.review(({ review }) => review !== null)

      const read = yield* f.call("read_agent_review", { pullRequest: f.pullRequest })

      const { review, job } = decodeReview(read.structuredContent)
      assert.equal(job.status, "finished")
      assert.equal(review?.markdown, markdown)
      assert.equal(review?.revision.head, f.revision.head)
    }),
  )

  it.live(
    "lists an Agent review the Thread started once it's written, and as cancelled once a re-review is cancelled",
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
            Effect.map(({ structuredContent }) =>
              decodeStarted(structuredContent).items.map((item) => [
                Predicate.isTagged(item, "AgentReview") && item.pullRequest,
                item.state,
              ]),
            ),
          )

        yield* start
        yield* f.review(({ review }) => review !== null)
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
        (yield* f.call("read_agent_review", { pullRequest: f.pullRequest })).structuredContent,
      )

      assert.equal(job.status === "failed" && job.reason.reason, "stale-revision")
    }),
  )
})

const reviewingFromThreads = Effect.gen(function* () {
  const f = yield* threadsFixtureWith({ git: true })
  yield* f.reviews.script({ submit: [answer] })
  const { pullRequest, revision, review } = seedGreeting(f.github, f.client)
  const startReview = glassCall("start_agent_review", { pullRequest, revision })

  return { ...f, review, startReview }
})

describe("Glass's Thread tools called by a Thread", () => {
  it.live("tells a Thread in its own transcript once a Thread its agent created ends", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const parent = yield* f.start(glassCall("create_thread", onThisDevice("hold:child")))

      yield* f.transcript(parent.id, settled(1))
      const [child] = (yield* f.threads).filter(({ id }) => id !== parent.id)
      yield* f.transcript(child!.id, holding)
      yield* f.release("child")

      const [, update] = yield* f.transcript(parent.id, settled(2))
      yield* f.send(parent.id, glassCall("list_started_work", {}))
      const [, , listed] = yield* f.transcript(parent.id, settled(3))

      assert.deepStrictEqual(threadEventsTold(update === undefined ? [] : [update]), [
        [child!.id, "ThreadFinished"],
      ])
      assert.deepStrictEqual(
        decodeStarted(JSON.parse(calledBy(listed).text)).items.map(
          (item) => Predicate.isTagged(item, "Thread") && item.thread.id,
        ),
        [child!.id],
      )
    }),
  )

  it.live("tells a Thread when a Thread its agent created waits on the user", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const parent = yield* f.start(glassCall("create_thread", onThisDevice("Say hi")))

      yield* f.transcript(parent.id, settled(2))
      const [child] = (yield* f.threads).filter(({ id }) => id !== parent.id)
      yield* f.send(child!.id, "Please ask a question")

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

      const refused = {
        status: "failed",
        text: "That Thread would ask the user less than you do, so you can't create it. Create one on this device with Claude Code instead, or ask the user to.",
      }

      assert.equal(createdIn(local).permissionMode, "default")
      assert.deepStrictEqual([calledBy(inSandbox), calledBy(pi)], [refused, refused])
      assert.equal((yield* f.threads).length, 2)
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
      const relaunched = yield* f.launch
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

describe("An Agent review started by a Thread", () => {
  it.live("is refused to a Thread in a Sandbox, and to a Thread with a Permission mode", () =>
    Effect.gen(function* () {
      const f = yield* reviewingFromThreads

      const sandboxed = yield* f.startSandbox(f.startReview)

      const withMode = yield* f.start(f.startReview, {
        harness: "claude-code",
        model: null,
        effort: null,
        permissionMode: "bypassPermissions",
      })

      const [fromSandbox] = callsIn(yield* f.transcript(sandboxed.id, callsSettled(1)))
      const [fromMode] = callsIn(yield* f.transcript(withMode.id, callsSettled(1)))

      assert.deepStrictEqual(
        [calledBy(fromSandbox), calledBy(fromMode)],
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
    }),
  )

  it.live(
    "starts for a Thread on this device with no Permission mode, keeping its Thread unlisted",
    () =>
      Effect.gen(function* () {
        const f = yield* reviewingFromThreads

        const thread = yield* f.start(f.startReview)
        const [started] = callsIn(yield* f.transcript(thread.id, callsSettled(1)))

        assert.equal(calledBy(started).status, "done")
        assert.equal((yield* f.review(({ review }) => review !== null)).review?.markdown, markdown)

        yield* f.send(thread.id, glassCall("list_threads", {}))
        const [, listed] = callsIn(yield* f.transcript(thread.id, callsSettled(2)))

        assert.deepStrictEqual(
          JSON.parse(calledBy(listed).text).threads.map(
            (entry: { readonly thread: { readonly id: string } }) => entry.thread.id,
          ),
          [thread.id],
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

const answerOnceLogged = (f: Fixture, threadId: string, reply: RequestAnswer) =>
  Effect.gen(function* () {
    const turns = yield* f.transcript(threadId, (all) =>
      all.some(({ parts }) => parts.some(isWaiting)),
    )

    const [request] = turns.flatMap(({ parts }) => parts.filter(isWaiting))
    const { events } = yield* eventsTool(f)

    yield* eventually(
      events().pipe(
        Effect.filterOrFail(
          (found) =>
            found.some(
              (event) =>
                Predicate.isTagged(event, "ThreadWaiting") &&
                event.requestId === request!.requestId,
            ),
          () => "Glass hasn't logged that the Thread waits yet",
        ),
      ),
    )
    yield* f.client.AnswerRequest({ threadId, requestId: request!.requestId, answer: reply })

    return request!._tag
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
        version: 1,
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

      const listed = yield* relaunched
        .WatchThreads()
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

      const starters = new Map(listed.map(({ id, startedBy }) => [id, startedBy]))
      assert.equal(starters.get(child.id), lead.id)
      assert.equal(starters.get(grandchild.id), child.id)
      assert.isNull(child.lead)
    }),
  )

  it.live("can't be started by a tool, though asked to", () =>
    Effect.gen(function* () {
      const f = yield* startGlass
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      const result = yield* f.call("create_thread", {
        ...onThisDevice("Look after the greeting"),
        lead: { name: "Greeter", mandate: "The greeting." },
      })

      assert.isFalse(result.isError, toolText(result))
      assert.isNull(decodeCreated(result.structuredContent).thread.lead)
    }),
  )

  it.live(
    "is told each time a Thread it started finishes, but never that it waits on the user",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        yield* f.send(lead.id, fileAnIssue)
        yield* f.transcript(lead.id, callsSettled(1))
        yield* f.send(lead.id, glassCall("create_thread", { ...onThisDevice("Say hi"), issue: 1 }))
        const child = createdIn(callsIn(yield* f.transcript(lead.id, callsSettled(2)))[1])
        yield* f.transcript(lead.id, settled(3))

        yield* f.send(child.id, "Please ask a question")

        const question = yield* answerOnceLogged(
          f,
          child.id,
          AnswerQuestion.make({ answers: [{ chosen: [], text: "Only source files" }] }),
        )

        yield* f.transcript(lead.id, settled(4))

        yield* f.send(child.id, "Please ask permission")
        const permission = yield* answerOnceLogged(f, child.id, AllowRequest.make({}))
        const turns = yield* f.transcript(lead.id, settled(5))

        assert.deepStrictEqual([question, permission], ["Question", "PermissionRequest"])
        assert.deepStrictEqual(
          turns.slice(2).map((update) => threadEventsTold([update]).at(-1)),
          [
            [child.id, "ThreadFinished"],
            [child.id, "ThreadFinished"],
            [child.id, "ThreadFinished"],
          ],
        )
      }),
  )

  it.live("ends its Subscriptions once retired, while its Threads stay", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const lead = yield* f.startLead("The greeting.")
      yield* f.send(lead.id, fileAnIssue)
      yield* f.transcript(lead.id, callsSettled(1))
      yield* f.send(lead.id, glassCall("create_thread", { ...onThisDevice("Say hi"), issue: 1 }))

      const child = createdIn(callsIn(yield* f.transcript(lead.id, callsSettled(2)))[1])

      const subscriptions = f.client
        .WatchSubscriptions({ subscriber: lead.id })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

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
