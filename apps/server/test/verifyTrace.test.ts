import { assert, it } from "@effect/vitest"
import { spansOf } from "../../../.agents/skills/verify-glass/scripts/otlp-receiver"
import {
  formatReport,
  type Span,
  summarize,
} from "../../../.agents/skills/verify-glass/scripts/trace"

const span = (
  name: string,
  startMs: number,
  endMs: number,
  attributes: Span["attributes"] = {},
  service = "glass-backend",
  kind: Span["kind"] = "internal",
): Span => ({
  service,
  traceId: "t",
  spanId: `${name}-${startMs}`,
  name,
  kind,
  startMs,
  endMs,
  failed: false,
  attributes,
})

const sql = (query: string, startMs: number, endMs: number, service?: string) =>
  span("sqlite", startMs, endMs, { "db.query.text": query }, service)

it("reads the OTLP JSON body Effect sends into spans tagged by service", () => {
  const body = JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: "service.name", value: { stringValue: "glass-agent-host" } }],
        },
        scopeSpans: [
          {
            scope: { name: "glass-agent-host" },
            spans: [
              {
                traceId: "a1",
                spanId: "b2",
                name: "stream.value",
                kind: 3,
                startTimeUnixNano: "1700000000001500000",
                endTimeUnixNano: "1700000000004000000",
                attributes: [
                  { key: "rpc", value: { stringValue: "WatchThreads" } },
                  { key: "nth", value: { intValue: 0 } },
                  { key: "bytes", value: { intValue: "2048" } },
                  { key: "since_subscribe_ms", value: { doubleValue: 12.5 } },
                ],
                status: { code: 2 },
              },
            ],
          },
        ],
      },
    ],
  })

  assert.deepStrictEqual(spansOf(body), [
    {
      service: "glass-agent-host",
      traceId: "a1",
      spanId: "b2",
      name: "stream.value",
      kind: "client",
      startMs: 1_700_000_000_001.5,
      endMs: 1_700_000_000_004,
      failed: true,
      attributes: { rpc: "WatchThreads", nth: 0, bytes: 2048, since_subscribe_ms: 12.5 },
    },
  ])
})

it("ranks SQL by total time, keeping each statement's maximum and call count", () => {
  const summary = summarize(
    [
      sql("SELECT * FROM thread", 0, 2),
      sql("SELECT * FROM thread", 10, 13),
      sql("SELECT * FROM thread", 20, 21),
      sql("UPDATE turn SET phase = ?", 30, 35),
      span("ListThreads", 0, 40, { "rpc.method": "ListThreads" }),
    ],
    0,
    100,
  )

  assert.deepStrictEqual(summary.sql, [
    { query: "SELECT * FROM thread", calls: 3, totalMs: 6, maxMs: 3 },
    { query: "UPDATE turn SET phase = ?", calls: 1, totalMs: 5, maxMs: 5 },
  ])
})

const rpcSpan = (method: string, startMs: number, endMs: number, kind: Span["kind"]) =>
  span(method, startMs, endMs, { "rpc.method": method }, "glass-backend", kind)

it("lists the slowest RPCs each service handled, leaving out its own calls and subscriptions", () => {
  const summary = summarize(
    [
      rpcSpan("StartThread", 0, 30, "server"),
      rpcSpan("ListThreads", 10, 15, "server"),
      rpcSpan("StartThread", 0, 29, "client"),
      rpcSpan("WatchThreads", 0, 90, "server"),
    ],
    0,
    100,
  )

  assert.deepStrictEqual(
    summary.rpcs.map(({ method, durationMs }) => [method, durationMs]),
    [
      ["StartThread", 30],
      ["ListThreads", 5],
    ],
  )
})

it("pairs each stall with the same service's SQL that overlaps it, longest first", () => {
  const summary = summarize(
    [
      span("backend.stall", 100, 180, { delay_ms: 80 }),
      sql("SELECT before", 50, 90),
      sql("SELECT short", 120, 125),
      sql("SELECT long", 95, 170),
      sql("SELECT after", 180, 190),
      sql("SELECT in host", 120, 160, "glass-agent-host"),
    ],
    0,
    200,
  )

  assert.deepStrictEqual(summary.stalls, [
    {
      service: "glass-backend",
      atMs: 100,
      delayMs: 80,
      sql: [
        { query: "SELECT long", durationMs: 75 },
        { query: "SELECT short", durationMs: 5 },
      ],
    },
  ])
})

const value = (rpc: string, nth: number, bytes: number, since: number) =>
  span("stream.value", since, since, { rpc, nth, bytes, since_subscribe_ms: since })

it("splits each stream's first value from the values after it", () => {
  const summary = summarize(
    [
      value("WatchThreads", 0, 9000, 40),
      value("WatchThreads", 1, 300, 60),
      value("WatchThreads", 2, 700, 80),
      value("WatchThreads", 0, 9000, 120),
      value("WatchPullRequests", 0, 100, 15),
    ],
    0,
    200,
  )

  assert.deepStrictEqual(summary.streams, [
    {
      rpc: "WatchThreads",
      subscriptions: 2,
      slowestFirstMs: 120,
      laterValues: 2,
      laterBytes: 1000,
      maxLaterBytes: 700,
    },
    {
      rpc: "WatchPullRequests",
      subscriptions: 1,
      slowestFirstMs: 15,
      laterValues: 0,
      laterBytes: 0,
      maxLaterBytes: 0,
    },
  ])
})

it("says so for each section the window recorded nothing in", () => {
  const report = formatReport(summarize([], 0, 1000), "trace.jsonl")

  for (const line of [
    "SQL: no SQL spans recorded",
    "RPCs: no RPC spans recorded",
    "Stalls: no backend.stall spans recorded",
    "Streams: no stream.value spans recorded",
  ]) {
    assert.include(report, line)
  }
})
