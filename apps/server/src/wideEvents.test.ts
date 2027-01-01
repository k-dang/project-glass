import { assert, it } from "@effect/vitest"
import { TourFailure } from "@glass/contracts"
import { Effect, Exit, Layer, Option, Schema, Tracer } from "effect"
import { SqlClient } from "effect/sql"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { testConfig } from "../test/testConfig"
import { warn } from "./diagnosticLog"
import { GitFailed } from "./git"
import { hideFromLog } from "./logSecrets"
import { annotateUnit, STORM_CALLS, STORM_WINDOW_MS, wideEvents, withUnit } from "./wideEvents"

const Line = Schema.Struct({
  level: Schema.String,
  message: Schema.optional(Schema.String),
  event: Schema.optional(Schema.String),
  trace_id: Schema.optional(Schema.String),
  launch_id: Schema.String,
  outcome: Schema.optional(Schema.String),
  duration_ms: Schema.optional(Schema.Number),
  source: Schema.String,
  pr: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  error: Schema.optional(
    Schema.Struct({
      tag: Schema.String,
      message: Schema.optional(Schema.String),
      reason: Schema.optional(Schema.String),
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
    const { lines, layer } = capture()

    const readBrief = Effect.fn("AgentReviews.readBrief")(function* () {
      yield* annotateUnit({ pr: "octo-org/hello-world#1", model: "openai/gpt-test" })
      yield* warn("Couldn't read a review brief", new Error("ENOENT: no such file"))

      return yield* new TourFailure({ message: "Try again.", reason: "runner", runner: null })
    })

    yield* readBrief().pipe(
      Effect.withSpan("StartAgentReview", { kind: "server" }),
      Effect.ignore,
      Effect.provide(layer),
    )

    const [warning, unit] = lines

    assert.strictEqual(lines.length, 2)
    assert.include(warning, { level: "WARN", message: "Couldn't read a review brief" })
    assert.deepStrictEqual(warning?.error, { tag: "Error", message: "ENOENT: no such file" })
    assert.strictEqual(warning?.trace_id, unit?.trace_id)
    assert.strictEqual(unit?.launch_id, warning?.launch_id)
    assert.include(unit, {
      level: "WARN",
      event: "StartAgentReview",
      outcome: "failure",
      pr: "octo-org/hello-world#1",
      model: "openai/gpt-test",
      source: "backend",
    })
    assert.deepStrictEqual(unit?.error, {
      tag: "TourFailure",
      message: "Try again.",
      reason: "runner",
    })
    assert.isNumber(unit?.duration_ms)
  }),
)

it.effect("says why a query, a git command, a promise, a connection and a defect failed", () =>
  Effect.gen(function* () {
    const { lines, layer } = capture()
    const sql = yield* SqlClient.SqlClient

    yield* Effect.all(
      [
        withUnit("Tour")(sql`SELECT * FROM missing`),
        withUnit("Tour")(
          new GitFailed({ args: ["fetch"], code: 128, stdout: "", stderr: "fatal: no remote\n" }),
        ),
        withUnit("Tour")(Effect.tryPromise(() => Promise.reject(new Error("the plugin threw")))),
        withUnit("Tour")(
          Effect.fail(
            new TypeError("fetch failed", {
              cause: new AggregateError([
                new Error("connect ECONNREFUSED ::1:80"),
                new Error("connect ECONNREFUSED 127.0.0.1:80"),
              ]),
            }),
          ),
        ),
        withUnit("Tour")(Effect.die(new Error("a broken invariant"))),
      ],
      { mode: "result" },
    ).pipe(Effect.ignoreCause, Effect.provide(layer))

    const [query, git, promise, connection, defect] = lines.map(({ error }) => error)

    assert.deepStrictEqual(query, {
      tag: "SqlError",
      message: "Failed to prepare statement: no such table: missing",
    })
    assert.deepStrictEqual(git, {
      tag: "GitFailed",
      message: "git fetch exited with code 128: fatal: no remote",
    })
    assert.include(promise?.message, "the plugin threw")
    assert.strictEqual(
      connection?.message,
      "fetch failed: connect ECONNREFUSED ::1:80: connect ECONNREFUSED 127.0.0.1:80",
    )
    assert.strictEqual(defect?.tag, "Defect")
    assert.match(defect?.message ?? "", /a broken invariant\n\s+at /)
    assert.deepStrictEqual(
      lines.map(({ level }) => level),
      ["WARN", "WARN", "WARN", "WARN", "ERROR"],
    )
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
)

it.effect("never writes the launch token or another credential, whichever way a line is made", () =>
  Effect.gen(function* () {
    const { raw, layer } = capture()
    yield* Layer.build(testConfig({ GLASS_TOKEN: "launch-token" }))
    hideFromLog("host-token")

    const failure = new Error(
      "GET http://127.0.0.1:1/rpc?token=launch-token, run -e T=host-token, https://ghp_1@github.com/o/r",
    )

    yield* Effect.all([
      warn("Couldn't connect", failure),
      warn(failure.message),
      Effect.logError(failure),
      Effect.fail(failure).pipe(withUnit("Tour"), Effect.ignore),
      Effect.die(failure).pipe(withUnit("Tour"), Effect.ignoreCause),
    ]).pipe(Effect.provide(layer))

    assert.lengthOf(raw, 5)

    for (const line of raw) {
      assert.include(line, "GET http://127.0.0.1:1/rpc?token=<hidden>")
      assert.include(line, "https://<hidden>@github.com/o/r")
      assert.notMatch(line, /launch-token|host-token|ghp_1/)
    }
  }).pipe(Effect.scoped),
)

it.effect("keeps a request's route and status without its URL or headers", () =>
  Effect.gen(function* () {
    const { raw, layer } = capture()

    yield* Effect.void.pipe(
      Effect.withSpan("GET", {
        kind: "server",
        attributes: {
          "http.route": "/thread-files/*",
          "http.request.method": "GET",
          "http.response.status_code": 200,
          "url.full": "http://localhost/thread-files/private",
          "http.request.header.authorization": "private",
        },
      }),
      Effect.provide(layer),
    )

    assert.notInclude(raw[0], "private")
    assert.include(JSON.parse(raw[0]!), {
      event: "GET",
      "http.request.method": "GET",
      "http.route": "/thread-files/*",
      "http.response.status_code": 200,
    })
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
