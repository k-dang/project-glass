import { type Cause, Deferred, Effect, Predicate, Queue, Schema, Sink, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { assert } from "vite-plus/test"
import { lineFramer } from "../src/agentHost/lineFramer"
import { playedHandle } from "./replay"

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

export const fakeCodex = Effect.gen(function* () {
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

  const say = (message: Schema.Json) =>
    Queue.offer(stdout, encoder.encode(`${JSON.stringify(message)}\n`))

  const hear = Queue.take(heard)

  const request = Effect.fnUntraced(function* (method: string) {
    const next = yield* hear
    assert.isTrue(Predicate.hasProperty(next, "method") && next.method === method, method)

    if (!Predicate.hasProperty(next, "id") || !Predicate.isNumber(next.id))
      assert.fail("Missing request ID")

    return next.id
  })

  const answer = Effect.fnUntraced(function* (method: string, result: Schema.JsonObject) {
    yield* say({ id: yield* request(method), result })
  })

  const greet = Effect.fnUntraced(function* (codexHome: string, version = "0.177.3") {
    yield* answer("initialize", { codexHome, userAgent: `glass/${version} (Linux)` })
    assert.deepStrictEqual(yield* hear, { method: "initialized" })
  })

  return {
    spawner: ChildProcessSpawner.make(() => Effect.succeed(handle)),
    say,
    hear,
    request,
    answer,
    greet,
    exit: (code: number, reason: string) =>
      Effect.gen(function* () {
        yield* Queue.offer(stderr, encoder.encode(reason))
        yield* Queue.end(stderr)
        yield* Queue.end(stdout)
        yield* Deferred.succeed(exitCode, ChildProcessSpawner.ExitCode(code))
      }),
  }
})
