import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Queue, Schema, Redacted, Result, Predicate } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isolatedHome } from "../../../test/harness"
import { fakeCodex } from "../../../test/fakeCodexServer"
import { HOST_CONTROL_DEADLINE } from "../../hostControl"
import type { RunningTurn, SessionCopy } from "../adapter"
import { refuseAll, startCodexAppServer, type ServerRequestHandlers } from "./appServer"
import { codexAdapter } from "./codexAdapter"
import type { Notification } from "./protocol"
import { asWritten } from "../../prompt"

const start = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  answer: ServerRequestHandlers = refuseAll,
  deliver: (notification: Notification) => Effect.Effect<void> = () => Effect.void,
) =>
  startCodexAppServer({ command: "codex", answer, deliver }).pipe(
    Effect.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
  )

it.effect("fails the model check when Codex never answers initialize", () =>
  Effect.gen(function* () {
    const codex = yield* fakeCodex

    const adapter = yield* codexAdapter("codex").pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, codex.spawner),
      Effect.provide(NodeServices.layer),
    )

    const check = yield* adapter.models.pipe(Effect.flip, Effect.forkChild)
    yield* codex.hear
    yield* TestClock.adjust("30 seconds")

    assert.strictEqual((yield* Fiber.join(check)).message, "Codex could not start.")
  }),
)

describe("startCodexAppServer", () => {
  it.effect("matches each answer to its request by id", () =>
    Effect.gen(function* () {
      const codex = yield* fakeCodex
      const client = yield* start(codex.spawner)

      const first = yield* client
        .request("turn/steer", {
          threadId: "t",
          expectedTurnId: "u",
          clientUserMessageId: "s",
          input: [],
        })
        .pipe(Effect.forkChild)

      const second = yield* client
        .request("turn/interrupt", { threadId: "t", turnId: "u" })
        .pipe(Effect.forkChild)

      assert.deepStrictEqual(yield* codex.hear, {
        id: 1,
        method: "turn/steer",
        params: { threadId: "t", expectedTurnId: "u", clientUserMessageId: "s", input: [] },
      })
      assert.deepStrictEqual(yield* codex.hear, {
        id: 2,
        method: "turn/interrupt",
        params: { threadId: "t", turnId: "u" },
      })

      yield* codex.say({ id: 2, result: {} })
      yield* codex.say({ id: 1, result: { turnId: "u", addedLater: true } })

      assert.deepStrictEqual(yield* Fiber.join(first), { turnId: "u" })
      assert.deepStrictEqual(yield* Fiber.join(second), {})
    }),
  )

  it.effect("fails a request Codex refuses with the error it sent", () =>
    Effect.gen(function* () {
      const codex = yield* fakeCodex
      const client = yield* start(codex.spawner)

      const steer = yield* client
        .request("turn/steer", {
          threadId: "t",
          expectedTurnId: "old",
          clientUserMessageId: "s",
          input: [],
        })
        .pipe(Effect.flip, Effect.forkChild)

      yield* codex.hear
      yield* codex.say({ id: 1, error: { code: -32600, message: "turn mismatch" } })

      const error = yield* Fiber.join(steer)
      assert.strictEqual(error._tag, "CodexRequestFailed")
      assert.deepInclude(error, { method: "turn/steer", code: -32600, message: "turn mismatch" })
    }),
  )

  it.effect("answers Codex's requests through the handlers and refuses unknown ones", () =>
    Effect.gen(function* () {
      const codex = yield* fakeCodex
      yield* start(codex.spawner, {
        ...refuseAll,
        "item/commandExecution/requestApproval": (params) =>
          Effect.succeed({ decision: params.command === "ls" ? "accept" : "decline" }),
      })

      yield* codex.say({ id: 7, method: "account/chatgptAuthTokens/refresh", params: {} })
      assert.deepStrictEqual(yield* codex.hear, {
        id: 7,
        error: { code: -32601, message: "Glass doesn't handle account/chatgptAuthTokens/refresh" },
      })

      yield* codex.say({
        id: "approval",
        method: "item/commandExecution/requestApproval",
        params: { threadId: "t", turnId: "u", itemId: "i", command: "ls", startedAtMs: 1 },
      })
      assert.deepStrictEqual(yield* codex.hear, { id: "approval", result: { decision: "accept" } })
    }),
  )

  it.effect("delivers the notifications it knows, newer item kinds included", () =>
    Effect.gen(function* () {
      const codex = yield* fakeCodex
      const delivered = yield* Queue.unbounded<Notification>()
      yield* start(codex.spawner, refuseAll, (notification) => Queue.offer(delivered, notification))

      yield* codex.say({ method: "thread/tokenUsage/updated", params: { threadId: "t" } })
      yield* codex.say({
        method: "item/agentMessage/delta",
        params: { threadId: "t", turnId: "u", itemId: "i", delta: "Hi", newField: 1 },
      })
      yield* codex.say({
        method: "item/started",
        params: { threadId: "t", turnId: "u", item: { type: "contextCompaction", id: "c" } },
      })

      assert.deepStrictEqual(yield* Queue.take(delivered), {
        method: "item/agentMessage/delta",
        params: { threadId: "t", itemId: "i", delta: "Hi" },
      })
      assert.deepStrictEqual(yield* Queue.take(delivered), {
        method: "item/started",
        params: {
          threadId: "t",
          item: { type: "other", kind: "contextCompaction", id: "c" },
        },
      })
    }),
  )

  it.effect("fails waiting requests and terminated with CodexStopped once Codex exits", () =>
    Effect.gen(function* () {
      const codex = yield* fakeCodex
      const client = yield* start(codex.spawner)

      const waiting = yield* client.request("config/read", {}).pipe(Effect.flip, Effect.forkChild)
      yield* codex.hear
      yield* codex.exit(1, "not logged in\n")

      const stopped = yield* client.terminated.pipe(Effect.flip)
      assert.strictEqual(stopped._tag, "CodexStopped")
      assert.strictEqual(stopped.message, "Codex app-server exited with code 1: not logged in")
      assert.deepStrictEqual(yield* Fiber.join(waiting), stopped)
      assert.deepStrictEqual(yield* client.request("config/read", {}).pipe(Effect.flip), stopped)
    }),
  )

  it.effect("fails with CodexNotInstalled when the command can't be found", () =>
    Effect.gen(function* () {
      const error = yield* startCodexAppServer({
        command: "codex-that-isnt-installed",
        answer: refuseAll,
        deliver: () => Effect.void,
      }).pipe(Effect.flip, Effect.provide(NodeServices.layer))

      assert.strictEqual(error._tag, "CodexNotInstalled")
    }),
  )
})

const openSession = Effect.fnUntraced(function* (saved?: string, copy?: SessionCopy) {
  const codex = yield* fakeCodex
  const home = yield* isolatedHome
  const location = join(home, "glass", "threads")
  const mapping = join(location, "glass-thread")

  if (saved !== undefined) {
    mkdirSync(location, { recursive: true })
    writeFileSync(mapping, saved)
  }

  if (copy !== undefined) {
    mkdirSync(location, { recursive: true })
    writeFileSync(join(location, copy.thread), "original-session")
  }

  const adapter = yield* codexAdapter("codex").pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, codex.spawner),
    Effect.provide(NodeServices.layer),
  )

  const recorded: Array<string> = []
  const ended = yield* Deferred.make<ReadonlyArray<string>>()
  const questionAsked = yield* Deferred.make<void>()

  const opening = yield* adapter
    .start({
      folder: home,
      thread: "glass-thread",
      skills: [],
      instructions: "",
      ...(copy !== undefined && { copy }),
      tools: { url: "http://127.0.0.1:9", bearer: Redacted.make("fake") },
      turnChanged: () => Effect.void,
      workingChanged: () => Effect.void,
      report: (event) =>
        Effect.gen(function* () {
          if (Predicate.isTagged(event, "PartSet") && Predicate.isTagged(event.part, "Steer"))
            recorded.push(event.part.message)

          if (Predicate.isTagged(event, "PartSet") && Predicate.isTagged(event.part, "Question"))
            yield* Deferred.succeed(questionAsked, undefined)

          if (Predicate.isTagged(event, "TurnEnded"))
            yield* Deferred.succeed(
              ended,
              (event.steersNotTakenIn ?? []).map(({ message }) => message),
            )

          return false
        }),
    })
    .pipe(Effect.forkChild)

  yield* codex.greet(home)
  yield* codex.answer("config/read", { config: {} })
  yield* codex.answer("model/list", { data: [], nextCursor: null })

  return {
    ...codex,
    home,
    mapping,
    opening,
    recorded,
    questionAsked: Deferred.await(questionAsked),
    ended: Deferred.await(ended),
  }
})

const JsonRequest = Schema.Struct({ id: Schema.Int, method: Schema.String, params: Schema.Unknown })

const secondTurn = { id: "turn-2", mark: "second" }

const thirdTurn = { id: "turn-3", mark: "third" }

for (const { when, running, listings, lastTurnId, leftOut } of [
  {
    when: "to its end while the Thread rests",
    running: null,
    listings: [{ listed: ["second", "first"], next: null }],
    lastTurnId: "second",
    leftOut: null,
  },
  {
    when: "without the Turn that runs all along",
    running: secondTurn,
    listings: [{ listed: ["second", "first"], next: secondTurn }],
    lastTurnId: "first",
    leftOut: "turn-2",
  },
  {
    when: "without a Turn that Codex never began",
    running: { id: "turn-2", mark: null },
    listings: [{ listed: ["first"], next: { id: "turn-2", mark: null } }],
    lastTurnId: "first",
    leftOut: "turn-2",
  },
  {
    when: "without a Turn that starts during the copy",
    running: null,
    listings: [
      { listed: ["second", "first"], next: secondTurn },
      { listed: ["second", "first"], next: secondTurn },
    ],
    lastTurnId: "first",
    leftOut: "turn-2",
  },
  {
    when: "with a Turn that ends during the copy",
    running: secondTurn,
    listings: [
      { listed: ["second", "first"], next: null },
      { listed: ["second", "first"], next: null },
    ],
    lastTurnId: "second",
    leftOut: null,
  },
  {
    when: "with a Turn that ends during the copy, but not the next one",
    running: secondTurn,
    listings: [
      { listed: ["second", "first"], next: thirdTurn },
      { listed: ["third", "second"], next: thirdTurn },
    ],
    lastTurnId: "second",
    leftOut: "turn-3",
  },
])
  it.effect(`starts a side chat from a copy of its Thread's session, ${when}`, () =>
    Effect.gen(function* () {
      let beside: RunningTurn | null = running
      const leavesOut: Array<string | null> = []

      const f = yield* openSession(undefined, {
        thread: "original",
        runningTurn: Effect.sync(() => beside),
        leavesOut: (turnId) => Effect.sync(() => void leavesOut.push(turnId)),
        instructions: "You are a side chat.",
      })

      const hear = f.hear.pipe(Effect.map(Schema.decodeUnknownSync(JsonRequest)))

      for (const { listed, next } of listings) {
        const listing = yield* hear
        assert.equal(listing.method, "thread/turns/list")
        beside = next
        yield* f.say({ id: listing.id, result: { data: listed.map((id) => ({ id })) } })
      }

      const fork = yield* hear
      assert.equal(fork.method, "thread/fork")
      assert.deepInclude(fork.params, { threadId: "original-session", lastTurnId })
      yield* f.say({ id: fork.id, result: { thread: { id: "copy" } } })

      const told = yield* hear
      assert.equal(told.method, "thread/inject_items")
      assert.deepInclude(told.params, { threadId: "copy" })
      assert.include(JSON.stringify(told.params), "You are a side chat.")
      assert.isFalse(existsSync(f.mapping))
      yield* f.say({ id: told.id, result: {} })

      yield* Fiber.join(f.opening)
      assert.equal(readFileSync(f.mapping, "utf8"), "copy")
      assert.deepStrictEqual(leavesOut, [leftOut])
    }),
  )

const message = (text: string) => ({
  message: text,
  prompt: asWritten(text),
  images: [],
  context: null,
})

const threadId = "session"

const opened = Effect.gen(function* () {
  const f = yield* openSession()
  yield* f.say({ id: yield* f.request("thread/start"), result: { thread: { id: threadId } } })

  return { ...f, session: yield* Fiber.join(f.opening) }
})

const running = Effect.gen(function* () {
  const f = yield* opened
  const { session } = f
  const sending = yield* Effect.forkChild(session.startTurn("glass-turn", message("First")))
  const turn = { id: "turn", status: "inProgress" }
  yield* f.say({ id: yield* f.request("turn/start"), result: { turn } })
  yield* Fiber.join(sending)

  return { ...f, turn }
})

it.effect("names its running Turn together with Codex's own Turn", () =>
  Effect.gen(function* () {
    const f = yield* opened
    const { runningTurn } = f.session
    assert.isNull(yield* runningTurn)

    const sending = yield* Effect.forkChild(f.session.startTurn("glass-turn", message("First")))
    const id = yield* f.request("turn/start")
    yield* f.say({ id, result: { turn: { id: "turn", status: "inProgress" } } })
    assert.equal(yield* Fiber.join(sending), "taken")
    assert.deepStrictEqual(yield* runningTurn, { id: "glass-turn", mark: "turn" })

    yield* f.say({
      method: "turn/completed",
      params: { threadId, turn: { id: "turn", status: "completed" } },
    })
    yield* f.ended
    assert.isNull(yield* runningTurn)
  }),
)

it.effect("says Codex refused a Turn, and names none once it has ended", () =>
  Effect.gen(function* () {
    const f = yield* opened
    const sending = yield* Effect.forkChild(f.session.startTurn("glass-turn", message("First")))
    const id = yield* f.request("turn/start")
    yield* f.say({ id, error: { code: -32600, message: "no" } })
    assert.equal(yield* Fiber.join(sending), "notTaken")
    yield* f.ended
    assert.isNull(yield* f.session.runningTurn)
  }),
)

it.effect("interrupts a stopped Turn before it withdraws the Turn's Question", () =>
  Effect.gen(function* () {
    const f = yield* running
    yield* f.say({
      method: "item/tool/requestUserInput",
      id: "question",
      params: {
        questions: [
          { id: "greeting", header: "", question: "Which one?", isOther: true, options: null },
        ],
      },
    })
    yield* f.questionAsked

    assert.isTrue(yield* f.session.stopTurn("glass-turn"))
    yield* f.request("turn/interrupt")
    assert.deepInclude(yield* f.hear, { id: "question" })
  }),
)

it.effect("won't Steer Codex with a skill, named by its Command or inside the message", () =>
  Effect.gen(function* () {
    const f = yield* running

    const skill = {
      name: "greet",
      description: "Greets the user.",
      path: "/greet/SKILL.md",
      scope: "user",
      enabled: true,
    }

    for (const text of ["/greet Ada", "Now $greet Ada"]) {
      const steering = yield* Effect.forkChild(Effect.flip(f.session.steer(message(text))))

      yield* f.say({
        id: yield* f.request("skills/list"),
        result: { data: [{ cwd: "/", skills: [skill], errors: [] }] },
      })

      assert.equal(
        (yield* Fiber.join(steering)).message,
        "The agent can only use a skill at the start of a Turn.",
      )
    }
  }),
)

const steering = Effect.gen(function* () {
  const f = yield* running
  const { session, turn } = f

  const sent = yield* Effect.forkChild(session.steer(message("Use tabs")).pipe(Effect.result))

  const { id, params } = Schema.decodeUnknownSync(
    Schema.Struct({
      method: Schema.Literal("turn/steer"),
      id: Schema.Int,
      params: Schema.Struct({ clientUserMessageId: Schema.String }),
    }),
  )(yield* f.hear)

  return {
    ...f,
    id,
    reply: Fiber.join(sent),
    accepted: f.say({ id, result: { turnId: turn.id } }),
    took: (method: "item/started" | "item/completed") =>
      f.say({
        method,
        params: {
          threadId,
          item: { type: "userMessage", id: "next", clientId: params.clientUserMessageId },
        },
      }),
    complete: f.say({
      method: "turn/completed",
      params: { threadId, turn: { ...turn, status: "completed" } },
    }),
    flush: Effect.gen(function* () {
      yield* f.say({ method: "unknown", id: "flushed", params: {} })
      assert.deepInclude(yield* f.hear, { id: "flushed" })
    }),
  }
})

for (const accepted of [true, false]) {
  it.effect(
    accepted
      ? "shows an accepted Steer once when Codex reports completion before replying"
      : "leaves a refused Steer out of a concurrent completion",
    () =>
      Effect.gen(function* () {
        const f = yield* steering
        yield* f.complete
        yield* f.flush
        yield* accepted
          ? f.accepted
          : f.say({ id: f.id, error: { code: -32600, message: "turn mismatch" } })
        assert.equal(Result.isSuccess(yield* f.reply), accepted)
        assert.deepStrictEqual(yield* f.ended, [])
        assert.deepStrictEqual(f.recorded, accepted ? ["Use tabs"] : [])
      }),
  )
}

it.effect("keeps a consumed Steer out of the Stop handback when the reply arrives last", () =>
  Effect.gen(function* () {
    const f = yield* steering
    yield* f.took("item/started")
    yield* f.flush
    assert.isTrue(yield* f.session.stopTurn("glass-turn"))
    yield* f.accepted
    yield* f.complete
    assert.isTrue(Result.isSuccess(yield* f.reply))
    assert.deepStrictEqual(yield* f.ended, [])
    assert.deepStrictEqual(f.recorded, ["Use tabs"])
  }),
)

it.effect(
  "hands back a confirmed Steer if Stop arrives before its reply and Codex never consumes it",
  () =>
    Effect.gen(function* () {
      const f = yield* steering
      assert.isTrue(yield* f.session.stopTurn("glass-turn"))
      yield* f.complete
      yield* f.accepted
      assert.isTrue(Result.isSuccess(yield* f.reply))
      assert.deepStrictEqual(yield* f.ended, ["Use tabs"])
      assert.deepStrictEqual(f.recorded, [])
    }),
)

it.effect("takes a matching completed item as delivery even if Codex never replies", () =>
  Effect.gen(function* () {
    const f = yield* steering
    yield* f.took("item/completed")
    yield* f.complete
    yield* f.flush
    assert.isTrue(Result.isSuccess(yield* f.reply))
    assert.deepStrictEqual(yield* f.ended, [])
    assert.deepStrictEqual(f.recorded, ["Use tabs"])
  }),
)

it.effect("keeps a new Codex Turn's Steer out of the Turn still finishing", () =>
  Effect.gen(function* () {
    const f = yield* steering
    yield* f.complete
    yield* f.say({
      method: "turn/started",
      params: { threadId: "session", turn: { id: "next", status: "inProgress" } },
    })
    yield* f.flush

    const next = yield* Effect.raceFirst(
      f.session.steer(message("Use spaces")).pipe(Effect.flip, Effect.as("refused")),
      f.hear.pipe(Effect.as("sent")),
    )

    assert.equal(next, "refused")
    yield* f.accepted
    yield* f.ended
    assert.deepStrictEqual(f.recorded, ["Use tabs"])
  }),
)

it.effect("shows a Steer consumed after an unreadable reply, even when stopped", () =>
  Effect.gen(function* () {
    const f = yield* steering
    yield* f.say({ id: f.id, result: {} })
    assert.isTrue(Result.isFailure(yield* f.reply))
    yield* f.took("item/started")
    yield* f.took("item/completed")
    assert.isTrue(yield* f.session.stopTurn("glass-turn"))
    yield* f.complete
    assert.deepStrictEqual(yield* f.ended, [])
    assert.deepStrictEqual(f.recorded, ["Use tabs"])
  }),
)

for (const lost of ["missing", "malformed", "process exit"]) {
  it.effect(`reports uncertain Steer delivery on ${lost} without inventing a Steer`, () =>
    Effect.gen(function* () {
      const f = yield* steering

      if (lost === "process exit") yield* f.exit(1, "stopped")
      else {
        if (lost === "malformed") yield* f.say({ id: f.id, result: {} })
        yield* f.complete
        yield* f.flush
        yield* TestClock.adjust(HOST_CONTROL_DEADLINE)
      }

      const reply = yield* f.reply

      if (Result.isSuccess(reply)) assert.fail("A lost reply confirmed delivery")
      assert.deepInclude(reply.failure, { deliveryUncertain: true })
      assert.deepStrictEqual(yield* f.ended, [])
      assert.deepStrictEqual(f.recorded, [])
    }),
  )
}

it.live("refuses to start work if the new Codex thread ID cannot be saved", () =>
  Effect.gen(function* () {
    const f = yield* openSession()
    const id = yield* f.request("thread/start")
    writeFileSync(join(f.home, "glass"), "Taken")
    yield* f.say({ id, result: { thread: { id: "session" } } })
    const error = yield* Fiber.join(f.opening).pipe(Effect.flip)
    assert.include(error.message, "save")
  }).pipe(Effect.scoped),
)

for (const [reason, answer] of [
  [
    "a refusal mentions another missing rollout",
    { error: { code: -32600, message: "no rollout found for thread id different" } },
  ],
  ["the resume reply names another thread", { result: { thread: { id: "different" } } }],
] as const) {
  it.live(`keeps the saved Codex ID when ${reason}`, () =>
    Effect.gen(function* () {
      const f = yield* openSession("kept")
      yield* f.say({
        id: yield* f.request("thread/resume"),
        ...answer,
      })

      const outcome = yield* Effect.raceFirst(
        Fiber.join(f.opening).pipe(Effect.flip, Effect.as("refused")),
        f.hear.pipe(Effect.as("retried")),
      )

      assert.equal(outcome, "refused")
      assert.equal(readFileSync(f.mapping, "utf8"), "kept")
    }).pipe(Effect.scoped),
  )
}
