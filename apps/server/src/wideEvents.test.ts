import { assert, it } from "@effect/vitest"
import { TourFailure } from "@glass/contracts"
import { Cause, Data, DateTime, Effect, Exit, Layer, Option, Schema, Tracer } from "effect"
import { warn } from "./diagnosticLog"
import {
  annotateUnit,
  recordUnit,
  STORM_CALLS,
  STORM_WINDOW_MS,
  wideEvents,
  withUnit,
} from "./wideEvents"

const Line = Schema.Struct({
  level: Schema.String,
  message: Schema.optional(Schema.String),
  source: Schema.String,
  launch_id: Schema.String,
  trace_id: Schema.optional(Schema.String),
  event: Schema.optional(Schema.String),
  outcome: Schema.optional(Schema.String),
  duration_ms: Schema.optional(Schema.Number),
  pr: Schema.optional(Schema.String),
  clone: Schema.optional(Schema.String),
  agent_ms: Schema.optional(Schema.Number),
  error: Schema.optional(
    Schema.Struct({
      tag: Schema.String,
      reason: Schema.optional(Schema.String),
      code: Schema.optional(Schema.String),
    }),
  ),
})

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Line))

const capture = () => {
  const raw: Array<string> = []
  const lines: Array<typeof Line.Type> = []

  const layer = wideEvents("backend", (line) => {
    raw.push(line)
    lines.push(decodeLine(line))
  })

  return { raw, lines, layer }
}

it.effect("writes one line for a unit of work, and its logs as they happen", () =>
  Effect.gen(function* () {
    const { raw, lines, layer } = capture()

    const readBrief = Effect.fn("AgentReviews.readBrief")(function* () {
      yield* annotateUnit({ pr: "octo-org/hello-world#1", clone: "existing" })
      yield* warn(
        "Couldn't read a review brief",
        Object.assign(new Error("secret file"), { code: "ENOENT" }),
      ).pipe(Effect.annotateLogs({ level: "DEBUG" }))

      return yield* new TourFailure({ message: "secret prompt", reason: "runner", runner: null })
    })

    yield* readBrief().pipe(
      Effect.withSpan("StartAgentReview", { kind: "server" }),
      Effect.ignore,
      Effect.provide(layer),
    )

    const [warning, unit] = lines

    assert.strictEqual(lines.length, 2)
    assert.include(warning, { level: "WARN", message: "Couldn't read a review brief" })
    assert.deepStrictEqual(warning?.error, { tag: "SystemError", code: "ENOENT" })
    assert.strictEqual(warning?.trace_id, unit?.trace_id)
    assert.include(unit, {
      level: "WARN",
      event: "StartAgentReview",
      outcome: "failure",
      pr: "octo-org/hello-world#1",
      clone: "existing",
      source: "backend",
    })
    assert.strictEqual(unit?.launch_id, warning?.launch_id)
    assert.deepStrictEqual(unit?.error, {
      tag: "TourFailure",
      reason: "runner",
    })
    assert.notInclude(raw.join("\n"), "secret")
    assert.isNumber(unit?.duration_ms)
  }),
)

it.effect("classifies a defect without copying its message, stack or nested error", () =>
  Effect.gen(function* () {
    const { raw, lines, layer } = capture()

    yield* Effect.die(new Error("secret reply", { cause: new Error("secret key") })).pipe(
      Effect.withSpan("ListPullRequests", { kind: "server" }),
      Effect.ignoreCause,
      Effect.provide(layer),
    )

    const [unit] = lines

    assert.include(unit, { level: "ERROR", outcome: "failure" })
    assert.strictEqual(unit?.error?.tag, "Defect")
    assert.notInclude(raw.join("\n"), "secret")
  }),
)

class PrivateFailure extends Data.TaggedError("secret tag") {}

it.effect(
  "keeps route templates and status without copying request data or unrelated span attributes",
  () =>
    Effect.gen(function* () {
      const { raw, layer } = capture()

      yield* Effect.fail(new PrivateFailure()).pipe(
        Effect.withSpan("GET", {
          kind: "server",
          attributes: {
            "http.route": "/thread-files/*",
            "http.request.method": "GET",
            "http.response.status_code": 403,
            "url.full": "http://localhost/thread-files/secret?token=secret",
            "user_agent.original": "secret user agent",
            "http.request.header.authorization": "secret credential",
            "rpc.method": "secret method",
            model: "secret reply",
            thread_id: { nested: "secret prompt" },
            source: "secret source",
          },
        }),
        Effect.ignore,
        Effect.provide(layer),
      )

      assert.notInclude(raw.join("\n"), "secret")
      assert.include(JSON.parse(raw[0]!), {
        event: "GET",
        source: "backend",
        "http.request.method": "GET",
        "http.route": "/thread-files/*",
        "http.response.status_code": 403,
      })
    }),
)

it.effect("does not format arbitrary logger payloads, annotations or failure details", () =>
  Effect.gen(function* () {
    const raw: Array<string> = []
    const layer = wideEvents("backend", (line) => raw.push(line))
    const secret = "secret prompt"
    const failure = new TourFailure({ message: secret, reason: "runner", runner: null })

    yield* Effect.all([
      Effect.logWarning(secret, { nested: { text: secret } }),
      Effect.logError("Provider failed", new Error(secret, { cause: failure })),
      Effect.logError("Provider failed", Cause.fail(failure)),
    ]).pipe(
      Effect.annotateLogs({
        source: secret,
        error: { message: secret },
        headers: { authorization: secret },
      }),
      Effect.provide(layer),
    )

    assert.lengthOf(raw, 3)
    assert.notInclude(raw.join("\n"), "secret")
    assert.deepStrictEqual(
      raw.map((line) => JSON.parse(line).source),
      ["backend", "backend", "backend"],
    )
  }),
)

it.effect("rejects caller-supplied trace text in both a request and its warning", () =>
  Effect.gen(function* () {
    const { raw, lines, layer } = capture()
    const parent = Tracer.externalSpan({ traceId: "secret prompt", spanId: "8765432109876543" })

    yield* warn("Reading changes").pipe(
      Effect.withSpan("LoadPullRequest", { kind: "server", parent }),
      Effect.provide(layer),
    )

    assert.notInclude(raw.join("\n"), "secret")
    assert.deepStrictEqual(
      lines.map((line) => line.trace_id),
      [undefined, undefined],
    )
  }),
)

it.effect(
  "validates individual unit fields, keeping grouping and counts without copying free text",
  () =>
    Effect.gen(function* () {
      const { raw, layer } = capture()
      const at = yield* DateTime.now

      const fields = {
        model: "secret/choice",
        head: "secret",
        effort: "secret",
        thread_id: "secret",
        turn_id: "bfc8aa7b-49a0-4d7a-ba9a-e5c443a92731",
        tool_calls: 3,
        extra: { prompt: "secret" },
      }

      yield* Effect.all([
        annotateUnit(fields).pipe(withUnit("Tour")),
        recordUnit("Turn", { startedAt: at, endedAt: at, exit: Exit.void, fields }),
      ]).pipe(Effect.provide(layer))

      assert.notInclude(raw.join("\n"), "secret")
      const [tour, turn] = raw.map((line) => JSON.parse(line))
      assert.match(tour.model_hash, /^[a-f0-9]{16}$/)
      assert.strictEqual(tour.model_hash, turn.model_hash)

      for (const line of [tour, turn])
        assert.include(line, { turn_id: fields.turn_id, tool_calls: 3 })
    }),
)

it.effect("a defective finalizer still makes a failed job an error", () =>
  Effect.gen(function* () {
    const { raw, lines, layer } = capture()

    yield* Effect.fail(new TourFailure({ message: "secret", reason: "runner", runner: null })).pipe(
      Effect.ensuring(Effect.die(new Error("secret cleanup"))),
      withUnit("Tour"),
      Effect.ignoreCause,
      Effect.provide(layer),
    )

    assert.include(lines[0], { level: "ERROR", outcome: "failure" })
    assert.deepStrictEqual(lines[0]?.error, { tag: "Defect" })
    assert.notInclude(raw.join("\n"), "secret")
  }),
)

it.effect("makes units from the tracer it is given, so they export like any other span", () =>
  Effect.gen(function* () {
    const lines: Array<typeof Line.Type> = []
    const spans: Array<Tracer.NativeSpan> = []

    const recording = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options)

        spans.push(span)

        return span
      },
    })

    yield* Effect.void.pipe(
      Effect.withSpan("PullRequestMirror.read"),
      withUnit("Tour"),
      Effect.provide(
        wideEvents("backend", (line) => lines.push(decodeLine(line))).pipe(
          Layer.provide(Layer.succeed(Tracer.Tracer)(recording)),
        ),
      ),
    )

    const [tour, read] = spans

    assert.deepStrictEqual(
      spans.map((span) => [span.name, span.status._tag]),
      [
        ["Tour", "Ended"],
        ["PullRequestMirror.read", "Ended"],
      ],
    )
    assert.strictEqual(Option.getOrUndefined(read!.parent), tour)
    assert.deepStrictEqual(
      lines.map(({ event, trace_id }) => ({ event, trace_id })),
      [{ event: "Tour", trace_id: tour!.traceId }],
    )
  }),
)

for (const source of ["backend", "agent-host"] as const)
  it.effect(`completes a ${source} span once and keeps host calls out of the unit log`, () =>
    Effect.gen(function* () {
      const lines: Array<typeof Line.Type> = []
      let completions = 0

      class RecordedSpan extends Tracer.NativeSpan {
        override end(...args: Parameters<Tracer.Span["end"]>) {
          completions++
          super.end(...args)
        }
      }

      const collector = Tracer.make({ span: (options) => new RecordedSpan(options) })
      yield* Effect.useSpan("LoadPullRequest", { kind: "server" }, (span) =>
        Effect.gen(function* () {
          yield* warn("Checking a file")
          span.end(span.status.startTime, Exit.void)

          if (source === "backend") span.end(span.status.startTime, Exit.void)
        }),
      ).pipe(
        Effect.provide(wideEvents(source, (line) => lines.push(decodeLine(line)))),
        Effect.provideService(Tracer.Tracer, collector),
      )
      assert.strictEqual(completions, 1)
      assert.deepStrictEqual(
        lines.map((line) => line.event ?? line.message),
        source === "backend" ? ["Checking a file", "LoadPullRequest"] : ["Checking a file"],
      )
    }),
  )

const listFeedbackNotes = (threadId: string) =>
  annotateUnit({ thread_id: threadId }).pipe(
    Effect.withSpan("ListFeedbackNotes", {
      kind: "server",
      attributes: { "rpc.method": "ListFeedbackNotes" },
    }),
  )

it.effect("warns once a window when one request repeats fast for the same Thread", () =>
  Effect.gen(function* () {
    const raw: Array<string> = []

    yield* Effect.gen(function* () {
      for (let calls = 0; calls < STORM_CALLS * 2; calls++)
        yield* listFeedbackNotes("42cd879c-fef1-4dd9-b259-b51f818a407d")

      for (let calls = 0; calls < STORM_CALLS - 1; calls++)
        yield* listFeedbackNotes("7217ce2f-f735-424e-9151-72583bc379f8")
    }).pipe(Effect.provide(wideEvents("backend", (line) => void raw.push(line))))

    const storms = raw.flatMap((line) => {
      const parsed = JSON.parse(line)

      return parsed.event === "RpcStorm" ? [parsed] : []
    })

    assert.deepStrictEqual(
      storms.map(({ at: _at, launch_id: _launch, platform: _platform, ...storm }) => storm),
      [
        {
          source: "backend",
          level: "WARN",
          message: "A request is repeating fast",
          event: "RpcStorm",
          "rpc.method": "ListFeedbackNotes",
          thread_id: "42cd879c-fef1-4dd9-b259-b51f818a407d",
          calls: STORM_CALLS,
          window_ms: STORM_WINDOW_MS,
        },
      ],
    )
  }),
)
