import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, describe, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Fiber, Layer, Queue, Schema, Sink, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import { playedHandle } from "../../../test/replay"
import { lineFramer } from "../lineFramer"
import { refuseAll, startCodexAppServer, type ServerRequestHandlers } from "./appServer"
import { codexAdapter } from "./codexAdapter"
import type { Notification } from "./protocol"

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

const fakeCodex = Effect.gen(function* () {
  const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const stderr = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const heard = yield* Queue.unbounded<Schema.Json>()
  const exitCode = yield* Deferred.make<ChildProcessSpawner.ExitCode>()
  const frame = lineFramer()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()

  const handle = playedHandle({
    stdout: Stream.fromQueue(stdout),
    stderr: Stream.fromQueue(stderr),
    exitCode: Deferred.await(exitCode),
    isRunning: Effect.succeed(true),
    stdin: Sink.forEach((chunk: Uint8Array) =>
      Queue.offerAll(
        heard,
        frame(decoder.decode(chunk)).map((line) => decodeLine(line)),
      ),
    ),
  })

  return {
    spawner: ChildProcessSpawner.make(() => Effect.succeed(handle)),
    say: (message: Schema.Json) =>
      Queue.offer(stdout, encoder.encode(`${JSON.stringify(message)}\n`)),
    hear: Queue.take(heard),
    exit: (code: number, reason: string) =>
      Effect.gen(function* () {
        yield* Queue.offer(stderr, encoder.encode(reason))
        yield* Queue.end(stderr)
        yield* Queue.end(stdout)
        yield* Deferred.succeed(exitCode, ChildProcessSpawner.ExitCode(code))
      }),
  }
})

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
        .request("turn/steer", { threadId: "t", expectedTurnId: "u", input: [] })
        .pipe(Effect.forkChild)

      const second = yield* client
        .request("turn/interrupt", { threadId: "t", turnId: "u" })
        .pipe(Effect.forkChild)

      assert.deepStrictEqual(yield* codex.hear, {
        id: 1,
        method: "turn/steer",
        params: { threadId: "t", expectedTurnId: "u", input: [] },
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
        .request("turn/steer", { threadId: "t", expectedTurnId: "old", input: [] })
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

      yield* codex.say({ id: 7, method: "item/tool/call", params: {} })
      assert.deepStrictEqual(yield* codex.hear, {
        id: 7,
        error: { code: -32601, message: "Glass doesn't handle item/tool/call" },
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
