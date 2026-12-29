import { assert, it } from "@effect/vitest"
import { ThreadError, TurnDone, TurnEnded } from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Predicate, Stream, SubscriptionRef } from "effect"
import { newThread, threadServicesFixture } from "../test/threadServicesFixture"
import { until } from "../test/until"
import { Issues } from "./Issues"
import { ThreadStandings } from "./ThreadStandings"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

const noneSettled = () => Effect.succeed(false)

it.live(
  "continues after a failed removal and skips a Thread brought back before the locked check",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture

      const createSettled = Effect.fnUntraced(function* () {
        const { id } = yield* f.create()
        const turn = yield* f.started

        yield* turn.emit(
          TurnEnded.make({
            turnId: turn.turnId,
            ended: { at: yield* DateTime.now, ending: TurnDone.make({}) },
          }),
        )
        yield* f.transcript(id, ({ turns }) => turns.some((item) => item.ended !== null))
        yield* f.threads.settle(id, noneSettled)

        return id
      })

      const failed = yield* createSettled()
      const id = yield* createSettled()
      const removed = yield* createSettled()

      const lead = yield* f.threads.createLead({
        ...newThread(""),
        permissionMode: null,
        name: "Greeter",
        lead: { mark: "compass", color: "violet" },
      })

      yield* f.threads.settle(lead.id, noneSettled)

      let subscriptions = 0

      const service = ThreadStandings.layer.pipe(
        Layer.provide(
          Layer.succeed(Threads, {
            ...f.threads,
            removeIf: (threadId, stillWanted, force) => {
              if (threadId === failed)
                return Effect.fail(new ThreadError({ message: "Could not stop agent" }))

              if (threadId === removed) return f.threads.removeIf(threadId, stillWanted, force)

              return f.threads
                .bringBack(threadId)
                .pipe(Effect.andThen(f.threads.removeIf(threadId, stillWanted, force)))
            },
          }),
        ),
        Layer.provide(Layer.succeed(Transcripts, f.transcripts)),
        Layer.provide(Layer.mock(Issues)({ watch: () => Stream.succeed([]) })),
        Layer.provide(
          Layer.succeed(ThreadPullRequests, {
            watch: () =>
              Stream.fromEffect(
                Effect.sync(() => {
                  subscriptions++

                  return []
                }),
              ),
            ofThread: () => Effect.succeed([]),
            recordMerged: () => Effect.void,
          }),
        ),
      )

      const settled = yield* ThreadStandings.pipe(Effect.provide(service))

      assert.isTrue(yield* settled.isSettled(id))
      assert.strictEqual(subscriptions, 0)

      const result = yield* settled.removeSettled([failed, id, removed, lead.id], true)

      assert.deepStrictEqual(result.failed, [failed])
      assert.sameMembers([...result.skipped], [id, lead.id])
      assert.deepStrictEqual(result.removed, [removed])
      assert.strictEqual(subscriptions, 1)
      assert.isFalse(yield* settled.isSettled(id))
      assert.isDefined(yield* f.threads.settlementHistory(id))
    }),
)

it.live(
  "shares standing rows with settlement watchers and replays the current list on reconnect",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const first = yield* f.create()
      const second = yield* f.create()
      const running = yield* SubscriptionRef.make<ReadonlySet<string>>(new Set())
      let subscriptions = 0

      const layer = ThreadStandings.layer.pipe(
        Layer.provide(Layer.succeed(Threads, f.threads)),
        Layer.provide(
          Layer.succeed(Transcripts, {
            ...f.transcripts,
            running: SubscriptionRef.changes(running),
          }),
        ),
        Layer.provide(Layer.mock(Issues)({ watch: () => Stream.succeed([]) })),
        Layer.provide(
          Layer.mock(ThreadPullRequests)({
            watch: () =>
              Stream.sync(() => {
                subscriptions++

                return []
              }),
          }),
        ),
      )

      const service = Context.get(yield* Layer.build(layer), ThreadStandings)

      const rows = Stream.fromQueue(
        yield* Stream.toQueue(service.watch(), { capacity: "unbounded" }),
      )

      const before = yield* until(rows, (list) => list.length === 2)
      const stalled = yield* Stream.toQueue(service.watch(), { capacity: 1 })
      yield* until(Stream.fromQueue(stalled))
      assert.deepStrictEqual(yield* until(service.watchSettled()), [])
      yield* SubscriptionRef.set(running, new Set([first.id]))

      const after = yield* until(rows, (list) =>
        list.some(
          (row) => row.threadId === first.id && Predicate.isTagged(row.standing, "Working"),
        ),
      )

      const other = before.find((row) => row.threadId === second.id)
      assert.isDefined(other)
      assert.strictEqual(
        after.find((row) => row.threadId === second.id),
        other,
      )
      assert.deepStrictEqual(yield* until(service.watch()), after)

      for (const busy of [false, true, false, true]) {
        yield* SubscriptionRef.set(running, new Set(busy ? [first.id] : []))
        yield* until(
          rows,
          (list) =>
            list.some(
              (row) =>
                row.threadId === first.id && Predicate.isTagged(row.standing, "Working") === busy,
            ),
          "a standing change while another reader is stalled",
        )
      }

      assert.strictEqual(subscriptions, 1)
    }),
)
