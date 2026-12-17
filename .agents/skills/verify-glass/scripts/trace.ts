import { Schema } from "effect"
import { closeSync, existsSync, openSync, readSync, statSync, writeFileSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { table } from "./table.ts"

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

const decodeSpan = Schema.decodeUnknownSync(Schema.fromJsonString(Span))

export const spansSize = (file: string) => (existsSync(file) ? statSync(file).size : 0)

const readSpans = (file: string, fromByte: number): ReadonlyArray<Span> => {
  const bytes = Buffer.alloc(Math.max(0, spansSize(file) - fromByte))

  if (bytes.length === 0) return []
  const fd = openSync(file, "r")

  try {
    readSync(fd, bytes, 0, bytes.length, fromByte)
  } finally {
    closeSync(fd)
  }

  const text = bytes.toString("utf8")

  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => decodeSpan(line))
}

const inWindow = (spans: ReadonlyArray<Span>, fromMs: number, toMs: number) =>
  spans.filter((span) => span.endMs >= fromMs && span.endMs <= toMs)

const durationOf = (span: Span) => span.endMs - span.startMs

const numberAttribute = (span: Span, key: string) => {
  const value = span.attributes[key]

  return Schema.is(Schema.Number)(value) ? value : undefined
}

const stringAttribute = (span: Span, key: string) => {
  const value = span.attributes[key]

  return Schema.is(Schema.String)(value) ? value : undefined
}

export interface SqlGroup {
  readonly query: string
  readonly calls: number
  readonly totalMs: number
  readonly maxMs: number
}

export interface RpcCall {
  readonly service: string
  readonly method: string
  readonly atMs: number
  readonly durationMs: number
  readonly failed: boolean
}

export interface Stall {
  readonly service: string
  readonly atMs: number
  readonly delayMs: number
  readonly sql: ReadonlyArray<{ readonly query: string; readonly durationMs: number }>
}

interface StreamStats {
  subscriptions: number
  slowestFirstMs: number | undefined
  laterValues: number
  estimatedLaterJson: { totalBytes: number; maxBytes: number } | undefined
}

export interface StreamGroup extends Readonly<StreamStats> {
  readonly rpc: string
}

export interface TraceSummary {
  readonly fromMs: number
  readonly toMs: number
  readonly spans: number
  readonly services: Readonly<Record<string, number>>
  readonly sql: ReadonlyArray<SqlGroup>
  readonly rpcs: ReadonlyArray<RpcCall>
  readonly stalls: ReadonlyArray<Stall>
  readonly streams: ReadonlyArray<StreamGroup>
}

const SLOWEST_RPCS = 15

const isSubscription = (method: string) => method.startsWith("Watch")

interface SqlSpan {
  readonly service: string
  readonly query: string
  readonly startMs: number
  readonly endMs: number
  readonly durationMs: number
}

const sqlSpansOf = (spans: ReadonlyArray<Span>): ReadonlyArray<SqlSpan> =>
  spans.flatMap((span) => {
    const query = stringAttribute(span, "db.query.text")

    return query === undefined
      ? []
      : [
          {
            service: span.service,
            query,
            startMs: span.startMs,
            endMs: span.endMs,
            durationMs: durationOf(span),
          },
        ]
  })

const sqlGroups = (sqlSpans: ReadonlyArray<SqlSpan>) => {
  const groups = new Map<string, { calls: number; totalMs: number; maxMs: number }>()

  for (const { query, durationMs } of sqlSpans) {
    const group = groups.get(query) ?? { calls: 0, totalMs: 0, maxMs: 0 }
    group.calls++
    group.totalMs += durationMs
    group.maxMs = Math.max(group.maxMs, durationMs)
    groups.set(query, group)
  }

  return [...groups]
    .map(([query, group]) => ({ query, ...group }))
    .toSorted((a, b) => b.totalMs - a.totalMs)
}

const slowestRpcs = (spans: ReadonlyArray<Span>) =>
  spans
    .flatMap((span) => {
      const method = stringAttribute(span, "rpc.method")

      return method === undefined || span.kind !== "server" || isSubscription(method)
        ? []
        : [
            {
              service: span.service,
              method,
              atMs: span.startMs,
              durationMs: durationOf(span),
              failed: span.failed,
            },
          ]
    })
    .toSorted((a, b) => b.durationMs - a.durationMs)
    .slice(0, SLOWEST_RPCS)

const stallsOf = (spans: ReadonlyArray<Span>, sqlSpans: ReadonlyArray<SqlSpan>) =>
  spans
    .flatMap((stall) =>
      stall.name === "backend.stall"
        ? [
            {
              service: stall.service,
              atMs: stall.startMs,
              delayMs: numberAttribute(stall, "delay_ms") ?? durationOf(stall),
              sql: sqlSpans
                .flatMap(({ service, startMs, endMs, query, durationMs }) =>
                  service === stall.service && endMs > stall.startMs && startMs < stall.endMs
                    ? [{ query, durationMs }]
                    : [],
                )
                .toSorted((a, b) => b.durationMs - a.durationMs),
            },
          ]
        : [],
    )
    .toSorted((a, b) => b.delayMs - a.delayMs)

const streamGroups = (spans: ReadonlyArray<Span>) => {
  const groups = new Map<string, StreamStats>()

  for (const span of spans) {
    if (span.name !== "stream.value") continue
    const rpc = stringAttribute(span, "rpc") ?? "unknown"
    const nth = numberAttribute(span, "nth")

    const group = groups.get(rpc) ?? {
      subscriptions: 0,
      slowestFirstMs: undefined,
      laterValues: 0,
      estimatedLaterJson: { totalBytes: 0, maxBytes: 0 },
    }

    if (nth === 0) {
      group.subscriptions++
      group.slowestFirstMs = Math.max(
        group.slowestFirstMs ?? 0,
        numberAttribute(span, "since_subscribe_ms") ?? 0,
      )
    } else {
      group.laterValues++
      const bytes = numberAttribute(span, "estimated_json_bytes")

      if (bytes === undefined) group.estimatedLaterJson = undefined
      else if (group.estimatedLaterJson) {
        group.estimatedLaterJson.totalBytes += bytes
        group.estimatedLaterJson.maxBytes = Math.max(group.estimatedLaterJson.maxBytes, bytes)
      }
    }

    groups.set(rpc, group)
  }

  return [...groups]
    .map(([rpc, group]) => ({ rpc, ...group }))
    .toSorted(
      (a, b) =>
        (b.estimatedLaterJson?.totalBytes ?? 0) - (a.estimatedLaterJson?.totalBytes ?? 0) ||
        (b.slowestFirstMs ?? 0) - (a.slowestFirstMs ?? 0),
    )
}

const summarize = (spans: ReadonlyArray<Span>, fromMs: number, toMs: number): TraceSummary => {
  const services: Record<string, number> = {}

  for (const span of spans) services[span.service] = (services[span.service] ?? 0) + 1
  const sqlSpans = sqlSpansOf(spans)

  return {
    fromMs,
    toMs,
    spans: spans.length,
    services,
    sql: sqlGroups(sqlSpans),
    rpcs: slowestRpcs(spans),
    stalls: stallsOf(spans, sqlSpans),
    streams: streamGroups(spans),
  }
}

const QUERY_WIDTH = 90

const oneLine = (query: string) => {
  const flat = query.replaceAll(/\s+/g, " ").trim()

  return flat.length > QUERY_WIDTH ? `${flat.slice(0, QUERY_WIDTH - 1)}…` : flat
}

const msText = (ms: number) => `${ms < 10 ? ms.toFixed(2) : ms.toFixed(1)}ms`

const kib = (bytes: number | undefined) =>
  bytes === undefined ? "-" : `${(bytes / 1024).toFixed(1)} KiB`

const SQL_ROWS = 10

const sqlSection = (sql: ReadonlyArray<SqlGroup>) => {
  if (sql.length === 0) return ["SQL: no SQL spans recorded"]
  const header = ["total", "max", "calls", "query"]

  const rows = (groups: ReadonlyArray<SqlGroup>) =>
    groups
      .slice(0, SQL_ROWS)
      .map((group) => [
        msText(group.totalMs),
        msText(group.maxMs),
        String(group.calls),
        oneLine(group.query),
      ])

  const totalMs = sql.reduce((sum, group) => sum + group.totalMs, 0)
  const calls = sql.reduce((sum, group) => sum + group.calls, 0)

  return [
    `SQL: ${calls} statements, ${sql.length} distinct, ${msText(totalMs)} in all`,
    "",
    "by total time",
    ...table(header, rows(sql), { textLast: true }),
    "",
    "by maximum time",
    ...table(header, rows(sql.toSorted((a, b) => b.maxMs - a.maxMs)), { textLast: true }),
    "",
    "by call count",
    ...table(header, rows(sql.toSorted((a, b) => b.calls - a.calls)), { textLast: true }),
  ]
}

const offset = (atMs: number, fromMs: number) => {
  const seconds = (atMs - fromMs) / 1000

  return `${seconds < 0 ? "-" : "+"}${Math.abs(seconds).toFixed(1)}s`
}

const rpcSection = (rpcs: ReadonlyArray<RpcCall>, fromMs: number) =>
  rpcs.length === 0
    ? ["RPCs: no RPC spans recorded"]
    : [
        `RPCs: ${rpcs.length} slowest, leaving out Watch subscriptions, which last until unsubscribed`,
        "",
        ...table(
          ["duration", "at", "service", "method"],
          rpcs.map((rpc) => [
            msText(rpc.durationMs),
            offset(rpc.atMs, fromMs),
            rpc.service,
            `${rpc.method}${rpc.failed ? " (failed)" : ""}`,
          ]),
          { textLast: true },
        ),
      ]

const STALL_SQL_ROWS = 5

const stallSection = (stalls: ReadonlyArray<Stall>, fromMs: number) =>
  stalls.length === 0
    ? ["Stalls: no backend.stall spans recorded"]
    : [
        `Stalls: ${stalls.length}`,
        ...stalls.flatMap((stall) => [
          "",
          `${msText(stall.delayMs)} at ${offset(stall.atMs, fromMs)} (${stall.service})${stall.sql.length === 0 ? ", no SQL overlapping" : ""}`,
          ...stall.sql
            .slice(0, STALL_SQL_ROWS)
            .map((sql) => `  ${msText(sql.durationMs).padStart(9)}  ${oneLine(sql.query)}`),
          ...(stall.sql.length > STALL_SQL_ROWS
            ? [`  … ${stall.sql.length - STALL_SQL_ROWS} more statements`]
            : []),
        ]),
      ]

const streamSection = (streams: ReadonlyArray<StreamGroup>) =>
  streams.length === 0
    ? ["Streams: no stream.value spans recorded"]
    : [
        `Streams: ${streams.length} RPCs`,
        "",
        ...table(
          ["subs", "slowest first", "later", "est. later JSON", "est. max JSON", "rpc"],
          streams.map((stream) => [
            String(stream.subscriptions),
            stream.slowestFirstMs === undefined ? "-" : msText(stream.slowestFirstMs),
            String(stream.laterValues),
            kib(stream.estimatedLaterJson?.totalBytes),
            kib(stream.estimatedLaterJson?.maxBytes),
            stream.rpc,
          ]),
          { textLast: true },
        ),
      ]

export const formatReport = (summary: TraceSummary, file: string) => {
  const services = Object.entries(summary.services)
    .map(([service, count]) => `${service} ${count}`)
    .join(", ")

  return [
    `trace: ${summary.spans} spans over ${((summary.toMs - summary.fromMs) / 1000).toFixed(1)}s (${services || "none"}) → ${file}`,
    "",
    ...sqlSection(summary.sql),
    "",
    ...rpcSection(summary.rpcs, summary.fromMs),
    "",
    ...stallSection(summary.stalls, summary.fromMs),
    "",
    ...streamSection(summary.streams),
  ].join("\n")
}

export const SPAN_EXPORT_DELAY_MS = 500

export const readWindow = async (spansFile: string, fromByte: number, fromMs: number) => {
  const toMs = Date.now()
  await sleep(SPAN_EXPORT_DELAY_MS * 3)
  const spans = inWindow(readSpans(spansFile, fromByte), fromMs, toMs)

  return { spans, summary: summarize(spans, fromMs, toMs) }
}

export const record = async (options: {
  readonly spansFile: string
  readonly outFile: string
  readonly seconds: number
}) => {
  const fromByte = spansSize(options.spansFile)
  const fromMs = Date.now()
  console.log(`Recording spans for ${options.seconds}s; drive the workload from another shell`)
  await sleep(options.seconds * 1000)
  const { spans, summary } = await readWindow(options.spansFile, fromByte, fromMs)
  writeFileSync(
    options.outFile,
    [...spans, { summary }].map((line) => `${JSON.stringify(line)}\n`).join(""),
  )
  console.log(formatReport(summary, options.outFile))
}
