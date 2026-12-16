import { assert, it } from "@effect/vitest"
import { ThreadError, TurnDone, TurnEnded } from "@glass/contracts"
import { DateTime, Effect, Layer, Stream } from "effect"
import { threadServicesFixture } from "../test/threadServicesFixture"
import { Issues } from "./Issues"
import { ThreadStandings } from "./ThreadStandings"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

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
        yield* f.threads.settle(id)

        return id
      })

      const failed = yield* createSettled()
      const id = yield* createSettled()
      const removed = yield* createSettled()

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
            forThread: () => Effect.succeed(undefined),
          }),
        ),
      )

      const settled = yield* ThreadStandings.pipe(Effect.provide(service))

      assert.isTrue(yield* settled.isSettled(id))
      assert.strictEqual(subscriptions, 0)

      const result = yield* settled.removeSettled([failed, id, removed], true)

      assert.deepStrictEqual(result.failed, [failed])
      assert.deepStrictEqual(result.skipped, [id])
      assert.deepStrictEqual(result.removed, [removed])
      assert.strictEqual(subscriptions, 1)
      assert.isFalse(yield* settled.isSettled(id))
      assert.isDefined(yield* f.threads.settlementHistory(id))
    }),
)
