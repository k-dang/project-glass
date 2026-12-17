import { assert, it } from "@effect/vitest"
import { RpcClientError } from "effect/rpc"
import { Socket } from "effect/socket"
import { PartAppended, PartSet, TextPart } from "@glass/contracts"
import { Deferred, Effect, Fiber, Predicate, Queue, Stream } from "effect"
import { followJournal } from "./hostJournal"

it.effect("saves through a stalled acknowledgement and sends only the newest cursor next", () =>
  Effect.gen(function* () {
    const sent = yield* Queue.unbounded<number>()
    const start = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const stopped = yield* Deferred.make<void>()
    const saved = yield* Deferred.make<void>()
    const position = { host: "original", saved: 7 }

    const events = Stream.range(8, 107, 1).pipe(
      Stream.map((sequence) => ({
        threadId: "thread",
        sequence,
        event: PartSet.make({
          turnId: "turn",
          index: 0,
          part: TextPart.make({ text: String(sequence) }),
        }),
      })),
      Stream.concat(Stream.never),
    )

    const following = yield* followJournal(
      (_id, _events, { through }) =>
        through === 107 ? Deferred.succeed(saved, undefined).pipe(Effect.asVoid) : Effect.void,
      {
        position,
        stream: Stream.unwrap(Deferred.await(start).pipe(Effect.as(events))),
        acknowledge: (through) =>
          Queue.offer(sent, through).pipe(
            Effect.andThen(through === 7 ? Deferred.await(release) : Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(stopped, undefined).pipe(Effect.asVoid)),
          ),
      },
    ).pipe(Effect.forkChild)

    assert.equal(yield* Queue.take(sent), 7)
    yield* Deferred.succeed(start, undefined)
    yield* Deferred.await(saved)
    yield* Deferred.succeed(release, undefined)
    assert.equal(yield* Queue.take(sent), 107)
    yield* Fiber.interrupt(following)
    assert.isTrue(yield* Deferred.isDone(stopped))
  }),
)

const entry = (threadId: string, sequence: number) => ({
  threadId,
  sequence,
  event: PartAppended.make({ turnId: threadId, index: 0, text: String(sequence) }),
})

it.effect("resumes a partially committed batch even when fresh text arrives before reconnect", () =>
  Effect.gen(function* () {
    const writingB = yield* Deferred.make<void>()
    const committed = new Map<string, number>()
    const appended: string[] = []

    const batch = [entry("a", 1), entry("b", 2), entry("a", 3)]

    const disconnected = new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1001, closeReason: "Dropped while saving B" }),
    })

    let replaying = false

    const follow = followJournal(
      (id, events, cursor) =>
        Effect.gen(function* () {
          if (id === "b" && !replaying) {
            yield* Deferred.succeed(writingB, undefined)

            yield* Effect.never
          }

          for (const event of events)
            if (Predicate.isTagged(event, "PartAppended")) appended.push(id + event.text)
          committed.set(id, cursor.through)
        }),
      {
        position: { host: "local", saved: 0 },
        stream: Stream.suspend(() =>
          Stream.fromArray(replaying ? [...batch, entry("a", 4)] : batch),
        ),
        acknowledge: () =>
          replaying
            ? Effect.never
            : Deferred.await(writingB).pipe(Effect.andThen(Effect.fail(disconnected))),
      },
      Effect.sync(() => new Map(committed)),
    )

    assert.equal(yield* Effect.flip(follow), disconnected)
    replaying = true
    yield* follow
    assert.deepStrictEqual(appended, ["a1", "a3", "b2", "a4"])
  }),
)
