import { Schema } from "effect"

export const SPAN_EXPORT_DELAY_MS = 500

export const SPAN_KINDS = ["internal", "server", "client", "producer", "consumer"] as const

export const Span = Schema.Struct({
  service: Schema.String,
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optional(Schema.String),
  name: Schema.String,
  kind: Schema.Literals(SPAN_KINDS),
  startMs: Schema.Number,
  endMs: Schema.Number,
  failed: Schema.Boolean,
  attributes: Schema.Record(Schema.String, Schema.Json),
})

export type Span = typeof Span.Type
