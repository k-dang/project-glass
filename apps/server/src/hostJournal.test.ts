import { assert, it } from "@effect/vitest"
import { RpcClientError } from "effect/rpc"
import { Socket } from "effect/socket"
import { PartAppended, PartSet, TextPart, TurnDone, TurnEnded, TurnStarted } from "@glass/contracts"
import {
  Cause,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Predicate,
  Queue,
  Stream,
} from "effect"
import { TestClock } from "effect/testing"
import type { HostEvent, JournalEntry } from "./agentHost/protocol"
import { followJournal, JOURNAL_APPEND_WINDOW } from "./hostJournal"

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

            return yield* Effect.never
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

it.effect(
  "coalesces PartAppended deltas over the append window into one save and acknowledge",
  () =>
    Effect.gen(function* () {
      const incoming = yield* Queue.unbounded<JournalEntry, Cause.Done>()
      const acks = yield* Queue.unbounded<number>()

      const saves = yield* Queue.unbounded<{
        readonly threadId: string
        readonly events: ReadonlyArray<HostEvent>
        readonly through: number
      }>()

      const following = yield* followJournal(
        (threadId, events, { through }) =>
          Queue.offer(saves, { threadId, events, through }).pipe(Effect.asVoid),
        {
          position: { host: "local", saved: 0 },
          stream: Stream.fromQueue(incoming),
          acknowledge: (through) => Queue.offer(acks, through).pipe(Effect.asVoid),
        },
      ).pipe(Effect.forkChild)

      assert.equal(yield* Queue.take(acks), 0)

      yield* Queue.offer(incoming, entry("a", 1))
      yield* Queue.offer(incoming, entry("b", 2))
      yield* TestClock.adjust(Duration.millis(20))
      yield* Queue.offer(incoming, entry("a", 3))
      yield* TestClock.adjust(Duration.millis(20))

      assert.equal(yield* Queue.size(saves), 0)
      assert.equal(yield* Queue.size(acks), 0)

      yield* TestClock.adjust(JOURNAL_APPEND_WINDOW)

      const savedA = yield* Queue.take(saves)
      const savedB = yield* Queue.take(saves)

      assert.deepStrictEqual(
        [savedA, savedB].map(({ threadId, events, through }) => ({
          threadId,
          texts: events.flatMap((event) =>
            Predicate.isTagged(event, "PartAppended") ? [event.text] : [],
          ),
          through,
        })),
        [
          { threadId: "a", texts: ["1", "3"], through: 3 },
          { threadId: "b", texts: ["2"], through: 2 },
        ],
      )
      assert.equal(yield* Queue.take(acks), 3)

      yield* Fiber.interrupt(following)
    }),
)

it.effect(
  "flushes buffered PartAppended entries immediately on PartSet, TurnEnded and TurnStarted",
  () =>
    Effect.gen(function* () {
      const incoming = yield* Queue.unbounded<JournalEntry, Cause.Done>()
      const acks = yield* Queue.unbounded<number>()

      const saves = yield* Queue.unbounded<{
        readonly threadId: string
        readonly tags: ReadonlyArray<HostEvent["_tag"]>
        readonly through: number
      }>()

      const at = yield* DateTime.now

      const following = yield* followJournal(
        (threadId, events, { through }) =>
          Queue.offer(saves, {
            threadId,
            tags: events.map(({ _tag }) => _tag),
            through,
          }).pipe(Effect.asVoid),
        {
          position: { host: "local", saved: 0 },
          stream: Stream.fromQueue(incoming),
          acknowledge: (through) => Queue.offer(acks, through).pipe(Effect.asVoid),
        },
      ).pipe(Effect.forkChild)

      assert.equal(yield* Queue.take(acks), 0)

      yield* Queue.offer(incoming, entry("a", 1))
      yield* Queue.offer(incoming, {
        threadId: "a",
        sequence: 2,
        event: PartSet.make({ turnId: "a", index: 1, part: TextPart.make({ text: "done" }) }),
      })

      assert.deepStrictEqual(yield* Queue.take(saves), {
        threadId: "a",
        tags: ["PartAppended", "PartSet"],
        through: 2,
      })
      assert.equal(yield* Queue.take(acks), 2)

      yield* Queue.offer(incoming, entry("a", 3))
      yield* Queue.offer(incoming, {
        threadId: "a",
        sequence: 4,
        event: TurnEnded.make({ turnId: "a", ended: { at, ending: TurnDone.make({}) } }),
      })

      assert.deepStrictEqual(yield* Queue.take(saves), {
        threadId: "a",
        tags: ["PartAppended", "TurnEnded"],
        through: 4,
      })
      assert.equal(yield* Queue.take(acks), 4)

      yield* Queue.offer(incoming, entry("a", 5))
      yield* Queue.offer(incoming, {
        threadId: "a",
        sequence: 6,
        event: TurnStarted.make({
          turnId: "next",
          message: "",
          images: [],
          context: null,
          feedback: [],
          sentAt: at,
        }),
      })

      assert.deepStrictEqual(yield* Queue.take(saves), {
        threadId: "a",
        tags: ["PartAppended", "TurnStarted"],
        through: 6,
      })
      assert.equal(yield* Queue.take(acks), 6)

      yield* Fiber.interrupt(following)
    }),
)

it.effect(
  "does not advance acknowledge when a connection drops while PartAppended entries are buffered",
  () =>
    Effect.gen(function* () {
      const incoming = yield* Queue.unbounded<
        JournalEntry,
        RpcClientError.RpcClientError | Cause.Done
      >()

      const acks: Array<number> = []
      const saved: Array<number> = []

      const disconnected = new RpcClientError.RpcClientError({
        reason: new Socket.SocketCloseError({ code: 1001, closeReason: "Dropped mid-batch" }),
      })

      const following = yield* followJournal(
        (_id, _events, { through }) =>
          Effect.sync(() => {
            saved.push(through)
          }),
        {
          position: { host: "local", saved: 5 },
          stream: Stream.fromQueue(incoming),
          acknowledge: (through) =>
            Effect.sync(() => {
              acks.push(through)
            }),
        },
      ).pipe(Effect.forkChild)

      yield* Queue.offer(incoming, entry("a", 6))
      yield* Queue.offer(incoming, entry("a", 7))
      yield* TestClock.adjust(Duration.millis(10))
      yield* Queue.fail(incoming, disconnected)

      assert.equal(yield* Fiber.join(following).pipe(Effect.flip), disconnected)
      assert.deepStrictEqual(saved, [])
      assert.deepStrictEqual(acks, [5])
    }),
)

it.effect("flushes buffered PartAppended entries immediately when the journal stream ends", () =>
  Effect.gen(function* () {
    const incoming = yield* Queue.unbounded<JournalEntry, Cause.Done>()
    const acks = yield* Queue.unbounded<number>()

    const saves: Array<{
      readonly threadId: string
      readonly count: number
      readonly through: number
    }> = []

    const following = yield* followJournal(
      (threadId, events, { through }) =>
        Effect.sync(() => {
          saves.push({ threadId, count: events.length, through })
        }),
      {
        position: { host: "local", saved: 0 },
        stream: Stream.fromQueue(incoming),
        acknowledge: (through) => Queue.offer(acks, through).pipe(Effect.asVoid),
      },
    ).pipe(Effect.forkChild)

    assert.equal(yield* Queue.take(acks), 0)

    yield* Queue.offer(incoming, entry("a", 1))
    yield* Queue.offer(incoming, entry("a", 2))
    yield* Queue.end(incoming)

    yield* Fiber.join(following)

    assert.deepStrictEqual(saves, [{ threadId: "a", count: 2, through: 2 }])
  }),
)
