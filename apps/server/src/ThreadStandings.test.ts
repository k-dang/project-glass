import { assert, it } from "@effect/vitest"
import { TurnDone, TurnEnded } from "@glass/contracts"
import { DateTime, Effect, Layer, Stream } from "effect"
import { threadServicesFixture } from "../test/threadServicesFixture"
import { Issues } from "./Issues"
import { ThreadStandings } from "./ThreadStandings"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

it.live("keeps a Thread brought back between bulk selection and the locked removal check", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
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

    let subscriptions = 0

    const service = ThreadStandings.layer.pipe(
      Layer.provide(
        Layer.succeed(Threads, {
          ...f.threads,
          removeIf: (threadId, stillWanted, force) =>
            f.threads
              .bringBack(threadId)
              .pipe(Effect.andThen(f.threads.removeIf(threadId, stillWanted, force))),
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

    const result = yield* settled.removeSettled([id], true)

    assert.deepStrictEqual(result.removed, [])
    assert.strictEqual(subscriptions, 1)
    assert.isFalse(yield* settled.isSettled(id))
    assert.isDefined(yield* f.threads.settlementHistory(id))
  }),
)
