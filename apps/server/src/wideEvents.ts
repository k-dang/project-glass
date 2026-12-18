import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import {
  burstCounter,
  GlassRpcs,
  RPC_PATH,
  SANDBOX_TUNNEL_PATH,
  THREAD_FILES_PATH,
  VISUALIZATIONS_PATH,
} from "@glass/contracts"
import {
  Cause,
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
  Schema,
  Tracer,
} from "effect"
import type { HttpClient } from "effect/http"
import { OtlpLogger, OtlpSerialization, OtlpTracer } from "effect/observability"
import { randomUUID } from "node:crypto"
import { MCP_PATH, mcpProtocol } from "./mcp/mcpHttp"
import {
  type LiteralText,
  projectUnit,
  type RecordedFields,
  traceId,
  type UnitFields,
} from "./unitFields"
import { untilDesktopStops } from "./desktopMain"
import { type DiagnosticError, diagnosticError } from "./diagnosticError"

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
  readonly trace_id: string | undefined
}

interface LogLine {
  readonly level: string
  readonly message: unknown
  readonly details: ReadonlyArray<unknown> | undefined
  readonly cause: string | undefined
  readonly trace_id: string | undefined
}

type Emit = (
  at: string,
  line: UnitLine | LogLine,
  extra: Iterable<readonly [string, unknown]>,
) => void

const units = new WeakMap<Tracer.Span, RecordedFields>()

const addFields = (span: Tracer.Span, fields: UnitFields) => {
  const safe = projectUnit(fields)
  const unit = units.get(span)

  if (unit !== undefined) Object.assign(unit, safe)

  for (const [key, value] of Object.entries(safe)) span.attribute(key, value)
}

const Job = Context.Reference<UnitFields | undefined>("@glass/server/DiagnosticJob", {
  defaultValue: () => undefined,
})

export const withUnit = <const Name extends string>(
  name: Name & LiteralText<NoInfer<Name>>,
  fields: UnitFields = {},
) => Effect.withSpan(name, { root: true, annotations: Context.make(Job, fields) })

const routes = new Set<string>([
  "/health",
  RPC_PATH,
  `${THREAD_FILES_PATH}/*`,
  `${SANDBOX_TUNNEL_PATH}/:threadId/:port`,
  `${VISUALIZATIONS_PATH}/:id`,
  MCP_PATH,
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/oauth/mcp/register",
  "/oauth/mcp/authorize",
  "/oauth/mcp/decision",
  "/oauth/mcp/token",
])

const mcpMethods = new Set(
  Array.from(
    mcpProtocol.clientRpcs.requests.keys(),
    (method) => `@effect/mcp/${mcpProtocol.protocolVersion}/${method}`,
  ),
)

const isMethod = Schema.is(
  Schema.Literals(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]),
)

const unitDetails = (span: Tracer.Span) => {
  const attributes = span.attributes
  const fields = units.get(span)

  if (Context.get(span.annotations, Job) !== undefined) return { event: span.name, fields }

  const method = attributes.get("http.request.method")

  if (isMethod(method)) {
    const route = attributes.get("http.route")
    const status = attributes.get("http.response.status_code")

    return {
      event: method,
      fields: {
        ...fields,
        "http.request.method": method,
        "http.route": Predicate.isString(route) && routes.has(route) ? route : undefined,
        "http.response.status_code": Predicate.isNumber(status) ? status : undefined,
      },
    }
  }

  if (GlassRpcs.requests.has(span.name))
    return { event: span.name, fields: { ...fields, "rpc.method": span.name } }

  const rpc = attributes.get("rpc.method")

  if (Predicate.isString(rpc) && mcpMethods.has(rpc))
    return { event: `McpServer.${rpc}`, fields: { ...fields, "rpc.method": rpc } }

  const delay = attributes.get("delay_ms")

  if (span.name === "backend.stall" && Predicate.isNumber(delay))
    return { event: span.name, fields: { delay_ms: delay } }

  return { event: "Unknown", fields }
}

const asUnit = (span: Tracer.Span, emit: Emit) => {
  const end = span.end.bind(span)

  span.end = (endTime, exit) => {
    if (Predicate.isTagged(span.status, "Ended")) return
    end(endTime, exit)
    const { event, fields } = unitDetails(span)

    emit(
      new Date(Number(endTime / 1_000_000n)).toISOString(),
      {
        ...endingOf(exit),
        event,
        duration_ms: Math.round(Number(endTime - span.status.startTime) / 1_000_000),
        trace_id: traceId(span.traceId),
      },
      Object.entries(fields ?? {}),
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
    const { message, level, timestamp, cause, annotations } = Logger.formatStructured.log(options)
    const [text, ...details] = Array.isArray(message) ? message : [message]

    emit(
      timestamp,
      {
        level,
        message: text,
        details: details.length === 0 ? undefined : details,
        cause,
        trace_id: traceId(options.fiber.cache.span?.traceId),
      },
      Object.entries(annotations),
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
    const text = Formatter.formatJson({ at, ...launch, ...Object.fromEntries(extra), ...line })
    const sink = stderr !== undefined && isLoud(line) ? stderr : stdout

    sink(text)
  }

  return (at, line, extra) => {
    const fields = Object.fromEntries(extra)
    write(at, line, Object.entries(fields))

    const method = fields["rpc.method"]

    if ("event" in line && Predicate.isString(method)) {
      const threadId = Predicate.isString(fields.thread_id) ? fields.thread_id : null

      if (storming(`${method} ${threadId}`, Date.parse(at)))
        write(
          at,
          {
            level: "WARN",
            message: "A request is repeating fast",
            details: undefined,
            cause: undefined,
            trace_id: undefined,
          },
          [
            ["event", "RpcStorm"],
            ["rpc.method", method],
            ["thread_id", threadId],
            ["calls", STORM_CALLS],
            ["window_ms", STORM_WINDOW_MS],
          ],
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

const stopped = (cause: Cause.Cause<unknown>) =>
  Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError("Stopped", cause)

const output = (source: Source, http: Layer.Layer<HttpClient.HttpClient>) => {
  const local = wideEvents(source, toStdout, toStderr)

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
  (source: Source, http: Layer.Layer<HttpClient.HttpClient>) =>
  <A, E>(main: Effect.Effect<A, E>) =>
    main.pipe(
      Effect.tapCause(stopped),
      Effect.provide(output(source, http)),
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
