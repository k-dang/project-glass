import { assert, it } from "@effect/vitest"
import { GlassRpcs } from "@glass/contracts"
import { Effect, Stream, Tracer } from "effect"
import { tracingValues } from "./handlers"

it.effect("traces each streamed value without splitting the chunks the RPC layer sends", () =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = []

    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options)
        spans.push(span)

        return span
      },
    })

    const rpc = GlassRpcs.requests.get("WatchThreadStandings")!
    const watch = tracingValues(() => Stream.fromArrays(["a", "bb"], ["ccc"]))

    const chunks = yield* watch(undefined, { rpc }).pipe(
      Stream.chunks,
      Stream.runCollect,
      Effect.provideService(Tracer.Tracer, tracer),
    )

    assert.deepStrictEqual(chunks, [["a", "bb"], ["ccc"]])
    assert.deepStrictEqual(
      spans.map((span) => [
        span.name,
        span.attributes.get("rpc"),
        span.attributes.get("nth"),
        span.attributes.get("bytes"),
      ]),
      [
        ["stream.value", "WatchThreadStandings", 0, 3],
        ["stream.value", "WatchThreadStandings", 1, 4],
        ["stream.value", "WatchThreadStandings", 2, 5],
      ],
    )
  }),
)
