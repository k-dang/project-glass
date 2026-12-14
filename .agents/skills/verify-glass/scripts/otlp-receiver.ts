import { Predicate, Schema } from "effect"
import type { AnyValue } from "effect/observability/OtlpResource"
import { appendFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { SPAN_KINDS, type Span } from "./trace.ts"

const AnyValue: Schema.Codec<AnyValue> = Schema.Struct({
  stringValue: Schema.optionalKey(Schema.NullOr(Schema.String)),
  intValue: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  doubleValue: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  boolValue: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  arrayValue: Schema.optionalKey(
    Schema.Struct({
      values: Schema.mutable(Schema.Array(Schema.suspend((): Schema.Codec<AnyValue> => AnyValue))),
    }),
  ),
})

const KeyValues = Schema.Array(Schema.Struct({ key: Schema.String, value: AnyValue }))

const TraceData = Schema.Struct({
  resourceSpans: Schema.Array(
    Schema.Struct({
      resource: Schema.Struct({ attributes: KeyValues }),
      scopeSpans: Schema.Array(
        Schema.Struct({
          spans: Schema.Array(
            Schema.Struct({
              traceId: Schema.String,
              spanId: Schema.String,
              parentSpanId: Schema.optional(Schema.String),
              name: Schema.String,
              kind: Schema.Number,
              startTimeUnixNano: Schema.String,
              endTimeUnixNano: Schema.String,
              attributes: KeyValues,
              status: Schema.Struct({ code: Schema.Number }),
            }),
          ),
        }),
      ),
    }),
  ),
})

const decodeTraceData = Schema.decodeUnknownSync(Schema.fromJsonString(TraceData))

const valueOf = (value: AnyValue): Schema.Json => {
  if (value.stringValue != null) return value.stringValue

  if (value.intValue != null) return Number(value.intValue)

  if (value.doubleValue != null) return value.doubleValue

  if (value.boolValue != null) return value.boolValue

  if (value.arrayValue !== undefined) return value.arrayValue.values.map(valueOf)

  return null
}

const record = (attributes: typeof KeyValues.Type) =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, valueOf(value)]))

const ms = (nanos: string) => Number(BigInt(nanos) / 1000n) / 1000

const STATUS_ERROR = 2

const kindOf = (kind: number) => SPAN_KINDS[kind - 1] ?? "internal"

const spansOf = (body: string): ReadonlyArray<Span> =>
  decodeTraceData(body).resourceSpans.flatMap(({ resource, scopeSpans }) => {
    const name = record(resource.attributes)["service.name"]
    const service = Schema.is(Schema.String)(name) ? name : "unknown"

    return scopeSpans.flatMap(({ spans }) =>
      spans.map((span) => ({
        service,
        traceId: span.traceId,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId || undefined,
        name: span.name,
        kind: kindOf(span.kind),
        startMs: ms(span.startTimeUnixNano),
        endMs: ms(span.endTimeUnixNano),
        failed: span.status.code === STATUS_ERROR,
        attributes: record(span.attributes),
      })),
    )
  })

export const serveOtlpReceiver = (spansFile: string, readyFile: string) => {
  const server = createServer((request, response) => {
    const chunks: Array<Buffer> = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      if (request.method === "POST" && request.url === "/v1/traces") {
        try {
          const spans = spansOf(Buffer.concat(chunks).toString("utf8"))

          if (spans.length > 0) {
            appendFileSync(spansFile, spans.map((span) => `${JSON.stringify(span)}\n`).join(""))
          }
        } catch (error) {
          console.log(
            `unreadable /v1/traces body: ${Predicate.isError(error) ? error.message : String(error)}`,
          )
          response.writeHead(400).end()

          return
        }
      }

      response.writeHead(200, { "content-type": "application/json" }).end("{}")
    })
  })

  server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    const port = address === null || Predicate.isString(address) ? 0 : address.port
    writeFileSync(readyFile, JSON.stringify({ port }))
  })
}
