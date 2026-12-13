import { assert, describe, it } from "@effect/vitest"
import { GlobalChatCaller } from "./McpCredentials"
import {
  InputPending,
  InputAnswered,
  InputCancelled,
  InputResult,
  InputTimedOut,
  type InboxItems,
  InputChoice,
  InputText,
} from "@glass/contracts"
import {
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Redacted,
  Schema,
  Scope,
  Stream,
} from "effect"
import { TestClock } from "effect/testing"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { calledBy, glassCall, settled, threadsFixture } from "../../test/threadsFixture"
import { withWatchedClock } from "../../test/deadlines"
import { startBackend } from "../../test/harness"
import { inboxWhen } from "../../test/inboxWhen"
import { connectMcp, initialize, mcpPost, toolResult, toolText } from "../../test/mcpClient"

const outside = (items: InboxItems) =>
  items.filter((item) => Predicate.isTagged(item, "AgentInput"))

const askResult = Schema.decodeUnknownSync(InputResult)

const approve = (backend: Effect.Success<ReturnType<typeof startBackend>>) =>
  backend.outsideAgents.issue("Claude Code")

const start = Effect.gen(function* () {
  const backend = yield* startBackend({})
  const bearer = yield* approve(backend)
  const mcp = yield* connectMcp(backend.baseUrl, bearer)

  return { ...backend, bearer, mcp }
})

const askUntilProgress = (baseUrl: string, bearer: Redacted.Redacted) =>
  Effect.gen(function* () {
    const opened = yield* mcpPost(baseUrl, initialize, { bearer })

    assert.equal(opened.status, 200)
    assert.ok(opened.sessionId !== undefined)

    yield* mcpPost(
      baseUrl,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { bearer, sessionId: opened.sessionId },
    )

    return yield* Effect.promise(async () => {
      const response = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${Redacted.value(bearer)}`,
          "mcp-session-id": opened.sessionId ?? "",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "request_input",
            arguments: { type: "question", blocking: true, title: "Ship the retry change?" },
            _meta: { progressToken: "ask-1" },
          },
        }),
      })

      const reader = response.body?.getReader()

      if (reader === undefined) throw new Error("request_input returned no body")

      const decoder = new TextDecoder()
      let text = ""

      while (!text.includes("notifications/progress")) {
        const chunk = await reader.read()

        if (chunk.value !== undefined) text += decoder.decode(chunk.value)

        if (chunk.done) break
      }

      return { status: response.status, text, reader }
    })
  })

describe("request_input", () => {
  it.live("returns the choice the user picks, dropping the question from the Inbox", () =>
    Effect.gen(function* () {
      const { client, mcp } = yield* start

      const call = mcp.request("tools/call", {
        name: "request_input",
        arguments: {
          type: "question",
          blocking: true,
          title: "Ship the retry change?",
          choices: ["Ship it", "Hold it"],
        },
      })

      const inFlight = yield* Effect.forkChild(call.response)
      const shown = yield* inboxWhen(client, (items) => outside(items).length === 1)
      const question = outside(shown)[0]

      assert.ok(question !== undefined)
      assert.deepStrictEqual(question.choices, ["Ship it", "Hold it"])

      yield* client.AnswerAgentInput({
        id: question.id,
        answer: InputChoice.make({ choice: "Hold it" }),
      })

      assert.deepStrictEqual(
        askResult(toolResult(yield* Fiber.join(inFlight)).structuredContent),
        InputAnswered.make({ answer: "Hold it", by: "choice" }),
      )
      assert.equal(outside(yield* inboxWhen(client, () => true)).length, 0)
    }),
  )

  it.effect("returns timed out and drops the question when nobody answers", () => {
    const timeout = Duration.seconds(1)

    return withWatchedClock(timeout, (deadlineSet) =>
      Effect.gen(function* () {
        const { client, mcp } = yield* start

        const call = mcp.request("tools/call", {
          name: "request_input",
          arguments: {
            type: "question",
            blocking: true,
            title: "Still there?",
            timeoutSeconds: Duration.toSeconds(timeout),
          },
        })

        const inFlight = yield* Effect.forkChild(call.response)

        const [asked] = outside(yield* inboxWhen(client, (items) => outside(items).length === 1))
        assert.isDefined(asked)

        yield* deadlineSet
        yield* TestClock.adjust(timeout)

        assert.deepStrictEqual(
          askResult(toolResult(yield* Fiber.join(inFlight)).structuredContent),
          InputTimedOut.make({}),
        )
        yield* inboxWhen(client, (items) => outside(items).length === 0)

        const late = yield* client
          .AnswerAgentInput({ id: asked.id, answer: InputText.make({ text: "too late" }) })
          .pipe(Effect.flip)

        assert.equal(late._tag, "AgentInputNotWaiting")
      }),
    )
  })

  it.effect("expires a nonblocking action while the caller is away", () => {
    const timeout = Duration.seconds(3)

    return withWatchedClock(timeout, (deadlineSet) =>
      Effect.gen(function* () {
        const { client, mcp } = yield* start

        const sent = yield* mcp.call("request_input", {
          type: "action",
          blocking: false,
          title: "Connect the account",
          timeoutSeconds: 3,
        })

        const { requestId } = Schema.decodeUnknownSync(InputPending)(sent.structuredContent)
        const [request] = outside(yield* inboxWhen(client, (items) => outside(items).length === 1))
        assert.deepStrictEqual(request?.choices, ["Done", "Unable to complete"])
        yield* deadlineSet
        yield* TestClock.adjust(timeout)
        yield* inboxWhen(client, (items) => outside(items).length === 0)
        assert.deepStrictEqual(
          (yield* mcp.call("get_input_result", { requestId })).structuredContent,
          InputTimedOut.make({}),
        )
      }),
    )
  })

  it.live("returns cancelled when Glass shuts down", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const backend = yield* startBackend({}).pipe(Scope.provide(scope))
      const bearer = yield* approve(backend)
      const mcp = yield* connectMcp(backend.baseUrl, bearer)

      const call = mcp.request("tools/call", {
        name: "request_input",
        arguments: { type: "question", blocking: true, title: "Ship the retry change?" },
      })

      const inFlight = yield* Effect.forkChild(call.response)

      yield* inboxWhen(backend.client, (items) => outside(items).length === 1)
      yield* Scope.close(scope, Exit.void)

      assert.deepStrictEqual(
        askResult(toolResult(yield* Fiber.join(inFlight)).structuredContent),
        InputCancelled.make({}),
      )
    }),
  )

  it.live("sends progress before the answer so the call outlives a client timeout", () =>
    Effect.gen(function* () {
      const backend = yield* startBackend({})
      const body = yield* askUntilProgress(backend.baseUrl, yield* approve(backend))

      assert.equal(body.status, 200)
      assert.include(body.text, "notifications/progress")
      assert.include(body.text, "ask-1")
      assert.equal(body.text.includes('"id":1'), false)

      const shown = yield* inboxWhen(backend.client, (items) => outside(items).length === 1)
      const question = outside(shown)[0]

      assert.ok(question !== undefined)
      yield* backend.client.AnswerAgentInput({
        id: question.id,
        answer: InputText.make({ text: "Ship it" }),
      })
      yield* Effect.promise(() => body.reader.cancel())
    }),
  )

  it.live("ends a waiting question when its agent is disconnected", () =>
    Effect.gen(function* () {
      const backend = yield* startBackend({})
      const body = yield* askUntilProgress(backend.baseUrl, yield* approve(backend))

      yield* inboxWhen(backend.client, (items) => outside(items).length === 1)

      const [thread] = yield* backend.client
        .WatchOutsideAgents()
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

      assert.ok(thread !== undefined)
      yield* backend.client.RevokeOutsideAgent({ id: thread.id })

      yield* inboxWhen(backend.client, (items) => outside(items).length === 0)

      const rest = yield* Effect.promise(async () => {
        const decoder = new TextDecoder()
        let text = ""

        for (let chunk = await body.reader.read(); !chunk.done; chunk = await body.reader.read()) {
          text += decoder.decode(chunk.value)
        }

        return text
      })

      assert.equal(rest.includes("Answered"), false)
    }),
  )

  it.live("withdraws a nonblocking approval when its outside agent is revoked", () =>
    Effect.gen(function* () {
      const { client, mcp } = yield* start

      const approval = yield* mcp.call("request_input", {
        type: "approval",
        blocking: false,
        title: "Use this rollout?",
      })

      const { requestId } = Schema.decodeUnknownSync(InputPending)(approval.structuredContent)
      const [request] = outside(yield* inboxWhen(client, (items) => outside(items).length === 1))
      assert.deepStrictEqual(request?.choices, ["Approve", "Deny"])

      const invalid = yield* client
        .AnswerAgentInput({ id: requestId, answer: InputText.make({ text: "Approve" }) })
        .pipe(Effect.flip)

      assert.equal(invalid._tag, "AgentInputNotWaiting")

      const [agent] = yield* client
        .WatchOutsideAgents()
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

      assert.ok(agent)
      yield* client.RevokeOutsideAgent({ id: agent.id })
      yield* inboxWhen(client, (items) => outside(items).length === 0)
    }),
  )

  it.live("refuses a second question from the same MCP session, not from another", () =>
    Effect.gen(function* () {
      const { baseUrl, bearer, client, mcp } = yield* start
      const otherTerminal = yield* connectMcp(baseUrl, bearer)

      const first = yield* Effect.forkChild(
        mcp.request("tools/call", {
          name: "request_input",
          arguments: { type: "question", blocking: true, title: "Ship the retry change?" },
        }).response,
      )

      yield* inboxWhen(client, (items) => outside(items).length === 1)

      const second = toolResult(
        yield* mcp.request("tools/call", {
          name: "request_input",
          arguments: { type: "question", blocking: true, title: "And the follow-up?" },
        }).response,
      )

      assert.isTrue(second.isError)
      assert.include(toolText(second), "already waiting")

      const other = yield* Effect.forkChild(
        otherTerminal.request("tools/call", {
          name: "request_input",
          arguments: { type: "question", blocking: true, title: "Rebase first?" },
        }).response,
      )

      const shown = outside(yield* inboxWhen(client, (items) => outside(items).length === 2))

      yield* Effect.forEach(shown, (question) =>
        client.AnswerAgentInput({
          id: question.id,
          answer: InputText.make({ text: "Yes" }),
        }),
      )
      yield* Fiber.join(first)
      yield* Fiber.join(other)
    }),
  )

  it.live("withdraws a stopped turn's question and accepts the next turn's request", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start()
      yield* f.transcript(thread.id, settled(1))

      const send = (title: string) =>
        f.send(thread.id, glassCall("request_input", { type: "question", blocking: true, title }))

      yield* send("First choice?")
      yield* inboxWhen(f.client, (items) =>
        outside(items).some((item) => item.title === "First choice?"),
      )
      yield* f.client.StopTurn({ threadId: thread.id })
      yield* f.transcript(thread.id, settled(2))
      yield* send("Next choice?")

      const [request] = outside(
        yield* inboxWhen(f.client, (items) =>
          outside(items).some((item) => item.title === "Next choice?"),
        ),
      )

      assert.ok(request)
      assert.equal(request.title, "Next choice?")
      yield* f.client.AnswerAgentInput({ id: request.id, answer: InputText.make({ text: "Yes" }) })
      yield* f.transcript(thread.id, settled(3))
      assert.isEmpty(outside(yield* inboxWhen(f.client, () => true)))
    }),
  )

  it.live("withdraws an unanswered review when the Global chat starts fresh", () =>
    Effect.gen(function* () {
      const { baseUrl, client, globalChat, mcpCredentials } = yield* startBackend({})

      const sessionId = yield* globalChat.sessions.pipe(
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      )

      const caller = GlobalChatCaller.make({ globalChatId: globalChat.id, sessionId })
      const mcp = yield* connectMcp(baseUrl, yield* mcpCredentials.issue(caller))

      const sent = yield* mcp.call("request_input", {
        type: "review",
        blocking: false,
        title: "Review this plan",
      })

      const { requestId } = Schema.decodeUnknownSync(InputPending)(sent.structuredContent)
      yield* inboxWhen(client, (items) => outside(items).some((item) => item.id === requestId))
      yield* client.StartGlobalChatFresh()
      yield* inboxWhen(client, (items) => outside(items).length === 0)
    }),
  )

  it.live("snapshots an image from the calling Thread folder", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start()
      yield* f.transcript(thread.id, settled(1))

      const data =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

      const path = join(f.worktree(thread.name), "screen.png")
      yield* Effect.promise(() => writeFile(path, Buffer.from(data, "base64")))
      yield* f.send(
        thread.id,
        glassCall("request_input", {
          type: "review",
          title: "Review screen",
          blocking: false,
          attachments: [{ name: "screen.png", path }],
        }),
      )
      const turn = calledBy((yield* f.transcript(thread.id, settled(2))).at(-1))
      assert.equal(turn.status, "done", turn.text)
      yield* Effect.promise(() => writeFile(path, "changed"))
      const [review] = outside(yield* inboxWhen(f.client, (items) => outside(items).length === 1))
      assert.ok(review)
      assert.deepStrictEqual(review.attachments, [{ name: "screen.png" }])
      assert.deepStrictEqual(yield* f.client.GetInputAttachments({ id: review.id }), [
        { name: "screen.png", mediaType: "image/png", data },
      ])
    }),
  )

  it.live("rejects invalid images and external file paths before publishing", () =>
    Effect.gen(function* () {
      const { client, mcp } = yield* start
      const request = { type: "review", title: "Review screen", blocking: false }

      const invalid = yield* mcp.call("request_input", {
        ...request,
        attachments: [{ name: "a.png", mediaType: "image/png", data: "bm90IGFuIGltYWdl" }],
      })

      assert.isTrue(invalid.isError)

      const local = yield* mcp.call("request_input", {
        ...request,
        attachments: [{ name: "a.png", path: "a.png" }],
      })

      assert.isTrue(local.isError)
      assert.isEmpty(outside(yield* inboxWhen(client, () => true)))
    }),
  )

  it.live("returns asynchronous review feedback to the originating Global chat", () =>
    Effect.gen(function* () {
      const { baseUrl, client, mcpCredentials, globalChat } = yield* startBackend({})

      const bearer = yield* mcpCredentials.issue(
        GlobalChatCaller.make({
          globalChatId: globalChat.id,
          sessionId: yield* globalChat.sessions.pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        }),
      )

      const mcp = yield* connectMcp(baseUrl, bearer)

      const result = yield* mcp.call("request_input", {
        type: "review",
        blocking: false,
        title: "Retry design",
        attachments: [{ name: "design.md", markdown: "# Retry" }],
      })

      const [review] = outside(yield* inboxWhen(client, (items) => outside(items).length === 1))
      assert.ok(review)
      assert.deepStrictEqual(result.structuredContent, InputPending.make({ requestId: review.id }))
      assert.equal(review.blocking, false)
      assert.deepStrictEqual(review.attachments, [{ name: "design.md" }])
      assert.deepStrictEqual(yield* client.GetInputAttachments({ id: review.id }), [
        { name: "design.md", markdown: "# Retry" },
      ])
      const listing = yield* mcp.call("list_inbox", {})
      assert.isFalse(listing.isError === true)
      assert.include(JSON.stringify(listing.structuredContent), "Retry design")
      assert.notInclude(JSON.stringify(listing.structuredContent), "# Retry")

      const other = yield* connectMcp(
        baseUrl,
        yield* mcpCredentials.issue(
          GlobalChatCaller.make({ globalChatId: "global-chat", sessionId: "other" }),
        ),
      )

      assert.isTrue((yield* other.call("get_input_result", { requestId: review.id })).isError)
      yield* client.AnswerAgentInput({
        id: review.id,
        answer: InputChoice.make({ choice: "Request changes", context: "Use jitter" }),
      })
      assert.deepStrictEqual(
        (yield* mcp.call("get_input_result", { requestId: review.id })).structuredContent,
        InputAnswered.make({ by: "choice", answer: "Request changes", context: "Use jitter" }),
      )
    }),
  )
})
