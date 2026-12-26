import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { burstCounter } from "@glass/contracts"
import {
  Array as Arr,
  Clock,
  Context,
  DateTime,
  Effect,
  Exit,
  Formatter,
  Layer,
  Logger,
  Option,
  Predicate,
  References,
  Tracer,
} from "effect"
import type { HttpClient } from "effect/http"
import { OtlpLogger, OtlpSerialization, OtlpTracer } from "effect/observability"
import { randomUUID } from "node:crypto"
import { stopped } from "./diagnosticLog"
import { untilDesktopStops } from "./desktopMain"
import { describe, type DiagnosticError, diagnosticError } from "./diagnosticError"
import { withoutSecrets } from "./logSecrets"

interface UnitFields {
  readonly pr?: string
  readonly head?: string
  readonly thread_id?: string
  readonly turn_id?: string | undefined
  readonly tool?: string
  readonly caller_id?: string
  readonly tool_failed?: boolean
  readonly harness?: string | null
  readonly model?: string | null
  readonly effort?: string | null
  readonly sandbox_provider?: string | null
  readonly clone?: "new" | "existing"
  readonly prefetched?: boolean
  readonly checkout_ms?: number
  readonly agent_ms?: number
  readonly ending?: string
  readonly delivery?: string
  readonly tool_calls?: number
  readonly failed_tool_calls?: number
  readonly ended_lookups?: number
  readonly to_dos_done?: number
  readonly subscriber?: string
  readonly subjects?: string
  readonly subscription_ids?: string
  readonly kinds?: string
}

type DurationField = "checkout_ms" | "agent_ms"

interface Ending {
  readonly level: "INFO" | "WARN" | "ERROR"
  readonly outcome: "success" | "failure" | "interrupted"
  readonly error: DiagnosticError | undefined
}

const endingOf = (exit: Exit.Exit<unknown, unknown>): Ending => {
  if (Exit.isSuccess(exit)) return { level: "INFO", outcome: "success", error: undefined }

  const error = diagnosticError(exit.cause)

  return error === undefined
    ? { level: "INFO", outcome: "interrupted", error }
    : { level: error.tag === "Defect" ? "ERROR" : "WARN", outcome: "failure", error }
}

interface UnitLine extends Ending {
  readonly event: string
  readonly duration_ms: number
  readonly trace_id: string
}

interface LogLine {
  readonly level: string
  readonly message: string
  readonly trace_id: string | undefined
}

type LogFields = (typeof References.CurrentLogAnnotations)["Service"]

type Emit = (at: string, line: UnitLine | LogLine, extra: LogFields) => void

const units = new WeakMap<Tracer.Span, UnitFields>()

const addFields = (span: Tracer.Span, fields: UnitFields) => {
  const unit = units.get(span)

  if (unit !== undefined) Object.assign(unit, fields)

  for (const [key, value] of Object.entries(fields)) span.attribute(key, value)
}

const Job = Context.Reference<UnitFields | undefined>("@glass/server/DiagnosticJob", {
  defaultValue: () => undefined,
})

export const withUnit = (name: string, fields: UnitFields = {}) =>
  Effect.withSpan(name, { root: true, annotations: Context.make(Job, fields) })

// WARNING: Never add a request's URL or headers here: both carry credentials, and request logging is off.
const loggedAttributes = [
  "http.request.method",
  "http.route",
  "http.response.status_code",
  "rpc.method",
  "delay_ms",
]

const unitDetails = (span: Tracer.Span) => ({
  ...Object.fromEntries(loggedAttributes.map((name) => [name, span.attributes.get(name)])),
  ...units.get(span),
})

const asUnit = (span: Tracer.Span, emit: Emit) => {
  const end = span.end.bind(span)

  span.end = (endTime, exit) => {
    if (Predicate.isTagged(span.status, "Ended")) return
    end(endTime, exit)

    emit(
      new Date(Number(endTime / 1_000_000n)).toISOString(),
      {
        ...endingOf(exit),
        event: span.name,
        duration_ms: Math.round(Number(endTime - span.status.startTime) / 1_000_000),
        trace_id: span.traceId,
      },
      unitDetails(span),
    )
  }

  units.set(span, {})

  const job = Context.get(span.annotations, Job)

  if (job !== undefined) addFields(span, job)

  return span
}

const unitOf = (span: Tracer.AnySpan | undefined) => {
  let current = span

  while (current !== undefined && Predicate.isTagged(current, "Span")) {
    if (units.has(current)) return current

    current = Option.getOrUndefined(current.parent)
  }

  return undefined
}

const localOnly = new WeakSet<Tracer.Tracer>([Tracer.nativeTracer])

export const tracingDetails = Effect.gen(function* () {
  return (yield* References.TracerEnabled) && !localOnly.has(yield* Effect.tracer)
})

const unitTracer = (emit: Emit) =>
  Layer.effect(Tracer.Tracer)(
    Effect.map(Effect.tracer, (inner) => {
      const tracer = Tracer.make({
        span: (options) => {
          const span = inner.span(options)

          return options.kind === "server" || options.root ? asUnit(span, emit) : span
        },
        context: inner.context,
      })

      if (localOnly.has(inner)) localOnly.add(tracer)

      return tracer
    }),
  )

const lineLogger = (emit: Emit) =>
  Logger.make((options) => {
    emit(
      options.date.toISOString(),
      {
        level: options.logLevel.toUpperCase(),
        message: Arr.ensure(options.message).map(describe).join(" "),
        trace_id: options.fiber.cache.span?.traceId,
      },
      {
        error: diagnosticError(options.cause),
        ...options.fiber.getRef(References.CurrentLogAnnotations),
      },
    )
  })

const launchId = randomUUID()

type Source = "backend" | "agent-host"

type Sink = (line: string) => void

const isLoud = (line: UnitLine | LogLine) => line.level === "WARN" || line.level === "ERROR"

export const STORM_CALLS = 50

export const STORM_WINDOW_MS = 5000

const emitter = (source: Source, stdout: Sink, stderr?: Sink): Emit => {
  const launch = {
    source,
    launch_id: launchId,
    platform: `${process.platform}-${process.arch}`,
  }

  const storming = burstCounter(STORM_CALLS, STORM_WINDOW_MS)

  const write: Emit = (at, line, extra) => {
    const text = withoutSecrets(Formatter.formatJson({ at, ...launch, ...extra, ...line }))
    const sink = stderr !== undefined && isLoud(line) ? stderr : stdout

    sink(text)
  }

  return (at, line, fields) => {
    write(at, line, fields)

    const method = fields["rpc.method"]

    if ("event" in line && Predicate.isString(method)) {
      const threadId = Predicate.isString(fields.thread_id) ? fields.thread_id : null

      if (storming(`${method} ${threadId}`, Date.parse(at)))
        write(
          at,
          {
            level: "WARN",
            message: "A request is repeating fast",
            trace_id: undefined,
          },
          {
            event: "RpcStorm",
            "rpc.method": method,
            thread_id: threadId,
            calls: STORM_CALLS,
            window_ms: STORM_WINDOW_MS,
          },
        )
    }
  }
}

const toStdout: Sink = (line) => process.stdout.write(`${line}\n`)

const toStderr: Sink = (line) => process.stderr.write(`${line}\n`)

export const wideEvents = (source: Source, stdout: Sink, stderr?: Sink) => {
  const emit = emitter(source, stdout, stderr)

  const logger = Logger.layer([lineLogger(emit)])

  return source === "backend" ? Layer.merge(logger, unitTracer(emit)) : logger
}

const output = (
  source: Source,
  http: Layer.Layer<HttpClient.HttpClient>,
  sink: Sink | undefined,
) => {
  const local =
    sink === undefined ? wideEvents(source, toStdout, toStderr) : wideEvents(source, sink)

  const resource = {
    serviceName: `glass-${source}`,
    attributes: { "service.instance.id": launchId },
  }

  return OtlpLogger.layerFromConfig({ resource, mergeWithExisting: true }).pipe(
    Layer.provideMerge(local),
    Layer.provideMerge(OtlpTracer.layerFromConfig({ resource })),
    Layer.provide([OtlpSerialization.layerJson, http]),
    Layer.tapCause((cause) => stopped(cause).pipe(Effect.provide(local))),
  )
}

export const runMain =
  (source: Source, http: Layer.Layer<HttpClient.HttpClient>, sink?: Sink) =>
  <A, E>(main: Effect.Effect<A, E>) =>
    main.pipe(
      Effect.tapCause(stopped),
      Effect.provide(output(source, http, sink)),
      untilDesktopStops,
      NodeRuntime.runMain({ disableErrorReporting: true }),
    )

export const annotateUnit = (fields: UnitFields) =>
  Effect.withFiber((fiber) =>
    Effect.sync(() => {
      const unit = unitOf(fiber.cache.span)

      if (unit !== undefined) addFields(unit, fields)
    }),
  )

export const recordDuration =
  (field: DurationField) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Clock.currentTimeMillis, (start) =>
      effect.pipe(
        Effect.onExit(() =>
          Effect.flatMap(Clock.currentTimeMillis, (end) => {
            const fields: Pick<UnitFields, DurationField> = { [field]: end - start }

            return annotateUnit(fields)
          }),
        ),
      ),
    )

const nanos = (at: DateTime.DateTime) => BigInt(DateTime.toEpochMillis(at)) * 1_000_000n

export const recordUnit = (
  name: "Turn" | "Update",
  unit: {
    readonly startedAt: DateTime.DateTime
    readonly endedAt: DateTime.DateTime
    readonly exit: Exit.Exit<unknown, unknown>
    readonly fields: UnitFields
  },
) =>
  Effect.withFiber((fiber) =>
    Effect.sync(() => {
      const span = fiber.getRef(Tracer.Tracer).span({
        name,
        parent: Option.none(),
        annotations: Context.make(Job, unit.fields),
        links: [],
        startTime: nanos(unit.startedAt),
        kind: "internal",
        root: true,
        sampled: true,
      })

      span.end(nanos(unit.endedAt), unit.exit)
    }),
  )
