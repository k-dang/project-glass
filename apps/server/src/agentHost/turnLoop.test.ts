import { assert, it } from "@effect/vitest"
import { AllowRequest, type TurnEnd, TurnStopped } from "@glass/contracts"
import { Deferred, Effect, Fiber, Predicate, Queue, Stream } from "effect"
import { Input, machine } from "./piTurn"
import type { HostEvent } from "./protocol"
import { waitingRequests } from "./requests"
import { permissionRequest } from "./toolCalls"
import { runTurns } from "./turnLoop"
import type { Steer } from "./turnPhase"
import { asWritten } from "../prompt"

const message = { message: "Build it", images: [], context: null }

const steer = (id: string): Steer => ({
  message: id,
  images: [],
  context: null,
  prompt: asWritten(id),
  id,
})

const kept = Effect.succeed(false)

const noCancel = () => Effect.succeed({ steers: [], others: [] })

it.live(
  "ends a Turn stopped when Stop comes after the harness's ending but before Glass takes it",
  () =>
    Effect.gen(function* () {
      const busy = yield* Deferred.make<void>()
      const resume = yield* Deferred.make<void>()
      const ended = yield* Deferred.make<TurnEnd>()

      const turns = yield* runTurns({
        harness: "pi",
        machine,
        events: Stream.never,
        turnChanged: () => Effect.void,
        withdraw: () => Effect.void,
        cancel: noCancel,
        report: (event) =>
          Predicate.isTagged(event, "TurnEnded")
            ? Deferred.succeed(ended, event.ended).pipe(Effect.as(false))
            : Deferred.succeed(busy, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.as(false),
              ),
      })

      yield* turns.begin("turn-1", message)
      yield* turns.offer(
        Input.Event({
          event: { type: "tool_execution_start", toolCallId: "call-1", toolName: "bash", args: {} },
        }),
      )
      yield* Deferred.await(busy)

      yield* turns.offer(Input.Accepted({ turnId: "turn-1", handled: true }))
      assert.isTrue(yield* turns.stop("turn-1"))
      yield* Deferred.succeed(resume, undefined)

      assert.deepStrictEqual((yield* Deferred.await(ended)).ending, TurnStopped.make({}))
    }).pipe(Effect.scoped),
)

it.effect("refuses an approval while pi is still clearing its queue for Stop", () =>
  Effect.gen(function* () {
    const clearing = yield* Deferred.make<void>()
    const cleared = yield* Deferred.make<void>()
    const inbox = yield* Queue.unbounded<Input>()
    const dialogs = waitingRequests(inbox)
    const replies: Array<string> = []

    const turns = yield* runTurns({
      harness: "pi",
      machine,
      events: Stream.fromQueue(inbox),
      report: () => kept,
      turnChanged: () => Effect.void,
      withdraw: dialogs.withdraw,
      cancel: () =>
        Deferred.succeed(clearing, undefined).pipe(
          Effect.andThen(Deferred.await(cleared)),
          Effect.andThen(dialogs.withdrawAll),
          Effect.andThen(noCancel),
        ),
    })

    yield* turns.begin("turn-1", message)
    yield* dialogs.ask(permissionRequest("ask", "write", { path: "notes.txt" }), (reply) =>
      Effect.sync(() => {
        replies.push(reply?.status ?? "cancelled")
      }),
    )
    const stop = yield* Effect.forkChild(turns.stop("turn-1"))
    yield* Deferred.await(clearing)

    const result = yield* dialogs
      .answerWhile(turns.isRunning)("ask", AllowRequest.make({}))
      .pipe(Effect.match({ onSuccess: () => "answered", onFailure: (e) => e._tag }))

    yield* Deferred.succeed(cleared, undefined)
    yield* Fiber.join(stop)

    assert.equal(result, "RequestNotWaiting")
    assert.deepStrictEqual(replies, ["cancelled"])
  }).pipe(Effect.scoped),
)

it.effect("ends a stopped Turn with the cancelled Steers it still held, stopping it once", () =>
  Effect.gen(function* () {
    let cancels = 0
    const ended = yield* Deferred.make<HostEvent>()

    const turns = yield* runTurns({
      harness: "pi",
      machine,
      events: Stream.never,
      report: (event) =>
        Predicate.isTagged(event, "TurnEnded")
          ? Deferred.succeed(ended, event).pipe(Effect.as(false))
          : kept,
      turnChanged: () => Effect.void,
      withdraw: () => Effect.void,
      cancel: () =>
        Effect.sync(() => {
          cancels += 1

          return { steers: ["b"], others: [{ message: "Then lint", images: [], context: null }] }
        }),
    })

    yield* turns.begin("turn-1", message)
    yield* turns.steer(steer("a"))
    yield* turns.steer(steer("b"))

    assert.isFalse(yield* turns.stop("turn-2"))
    assert.isTrue(yield* turns.stop("turn-1"))
    assert.isTrue(yield* turns.stop("turn-1"))
    assert.isFalse(yield* turns.steer(steer("c")))

    yield* turns.offer(Input.Accepted({ turnId: "turn-1", handled: true }))

    const reported = yield* Deferred.await(ended)
    assert.ok(Predicate.isTagged(reported, "TurnEnded"))
    assert.deepStrictEqual(reported.ended.ending, TurnStopped.make({}))
    assert.deepStrictEqual(reported.steersNotTakenIn, [
      { message: "b", images: [], context: null },
      { message: "Then lint", images: [], context: null },
    ])
    assert.equal(cancels, 1)
  }).pipe(Effect.scoped),
)

it.effect("hands back the Steers a stop cancels after its caller stopped waiting", () =>
  Effect.gen(function* () {
    const cancelling = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const cancelled = yield* Deferred.make<void>()
    const ended = yield* Deferred.make<HostEvent>()

    const turns = yield* runTurns({
      harness: "pi",
      machine,
      events: Stream.never,
      report: (event) =>
        Predicate.isTagged(event, "TurnEnded")
          ? Deferred.succeed(ended, event).pipe(Effect.as(false))
          : kept,
      turnChanged: () => Effect.void,
      withdraw: () => Effect.void,
      cancel: () =>
        Deferred.succeed(cancelling, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(Deferred.succeed(cancelled, undefined)),
          Effect.as({ steers: ["a"], others: [] }),
        ),
    })

    yield* turns.begin("turn-1", message)
    yield* turns.steer(steer("a"))
    const stopping = yield* Effect.forkChild(turns.stop("turn-1"))
    yield* Deferred.await(cancelling)
    yield* Fiber.interrupt(stopping)
    yield* Deferred.succeed(release, undefined)
    yield* Deferred.await(cancelled)
    yield* turns.offer(Input.Accepted({ turnId: "turn-1", handled: true }))

    const reported = yield* Deferred.await(ended)
    assert.ok(Predicate.isTagged(reported, "TurnEnded"))
    assert.deepStrictEqual(reported.steersNotTakenIn, [{ message: "a", images: [], context: null }])
  }).pipe(Effect.scoped),
)

it.effect(
  "stops a Turn once a report finds the journal over budget, ending it with the Steers its stop handed back",
  () =>
    Effect.gen(function* () {
      const ended = yield* Deferred.make<HostEvent>()
      const cancelling = yield* Deferred.make<void>()

      const turns = yield* runTurns({
        harness: "pi",
        machine,
        events: Stream.never,
        report: (event) =>
          Predicate.isTagged(event, "TurnEnded")
            ? Deferred.succeed(ended, event).pipe(Effect.as(false))
            : Effect.succeed(true),
        turnChanged: () => Effect.void,
        withdraw: () => Effect.void,
        cancel: () =>
          Deferred.succeed(cancelling, undefined).pipe(Effect.as({ steers: ["a"], others: [] })),
      })

      yield* turns.begin("turn-1", message)
      yield* turns.steer(steer("a"))
      yield* turns.offer(
        Input.Event({
          event: { type: "extension_ui_request", id: "note", method: "notify", message: "Lots" },
        }),
      )
      yield* Deferred.await(cancelling)
      yield* turns.offer(Input.Accepted({ turnId: "turn-1", handled: true }))

      assert.deepInclude(yield* Deferred.await(ended), {
        turnId: "turn-1",
        steersNotTakenIn: [{ message: "a", images: [], context: null }],
      })
    }).pipe(Effect.scoped),
)
