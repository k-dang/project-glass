import { assert, it } from "@effect/vitest"
import { GlassRpcs } from "@glass/contracts"
import { Effect, Stream, Tracer } from "effect"
import { tracingValues } from "./handlers"
import { wideEvents } from "./wideEvents"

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
    const watch = tracingValues(() => Stream.fromArrays(["a", "éø"], ["ccc"]))

    const chunks = yield* watch(undefined, { rpc }).pipe(
      Stream.chunks,
      Stream.runCollect,
      Effect.provide(wideEvents("backend", () => assert.fail("Unexpected unit"))),
      Effect.provideService(Tracer.Tracer, tracer),
    )

    assert.deepStrictEqual(chunks, [["a", "éø"], ["ccc"]])
    assert.deepStrictEqual(
      spans.map((span) => [
        span.name,
        span.attributes.get("rpc"),
        span.attributes.get("nth"),
        span.attributes.get("estimated_json_bytes"),
      ]),
      [
        ["stream.value", "WatchThreadStandings", 0, 3],
        ["stream.value", "WatchThreadStandings", 1, 6],
        ["stream.value", "WatchThreadStandings", 2, 5],
      ],
    )
  }),
)

it.effect("does not serialize stream values for a file-only logger or disabled tracing", () =>
  Effect.gen(function* () {
    let encodings = 0
    const value = { toJSON: () => ++encodings }
    const rpc = GlassRpcs.requests.get("WatchThreadStandings")!

    const collect = tracingValues(() => Stream.make(value))(undefined, { rpc }).pipe(
      Stream.runCollect,
    )

    const tracer = Tracer.make({ span: (options) => new Tracer.NativeSpan(options) })
    assert.deepStrictEqual(yield* collect, [value])
    assert.deepStrictEqual(
      yield* collect.pipe(
        Effect.provide(wideEvents("backend", () => assert.fail("Unexpected unit"))),
      ),
      [value],
    )
    assert.deepStrictEqual(
      yield* collect.pipe(
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.withTracerEnabled(false),
      ),
      [value],
    )
    yield* collect.pipe(
      Effect.provideService(Tracer.Tracer, tracer),
      Effect.withSpan("not-sampled", { sampled: false }),
    )
    assert.strictEqual(encodings, 0)
    yield* collect.pipe(Effect.provideService(Tracer.Tracer, tracer))
    assert.strictEqual(encodings, 1)

    const raw = tracingValues(() => Stream.make(1n))(undefined, { rpc })
    assert.deepStrictEqual(
      yield* raw.pipe(Stream.runCollect, Effect.provideService(Tracer.Tracer, tracer)),
      [1n],
    )
  }),
)
