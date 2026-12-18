import { Schema, Struct } from "effect"
import { CheckoutRunReason } from "./checkoutRun"
import { EventKind } from "./event"
import { AgentHarness } from "./harness"
import { referenceText } from "./pullRequest"
import { parsePullRequestReference } from "./pullRequestUrl"

export const DIAGNOSTIC_FORMAT = "glass/1"

export const BackendDiagnostic = Schema.Struct({ diagnostic: Schema.String })

export const burstCounter = (limit: number, windowMs: number) => {
  const windows = new Map<string, { start: number; count: number }>()

  return (key: string, atMs: number): boolean => {
    let current = windows.get(key)

    if (current === undefined || atMs - current.start >= windowMs) {
      for (const [other, { start }] of windows) if (atMs - start >= windowMs) windows.delete(other)

      current = { start: atMs, count: 0 }
      windows.set(key, current)
    }

    current.count++

    return current.count === limit
  }
}

export const DiagnosticPullRequest = Schema.String.check(
  Schema.makeFilter((key) => {
    const ref = parsePullRequestReference(key)

    return ref !== null && referenceText(ref) === key
  }),
)

export const Remounting = Schema.TaggedStruct("Remounting", {
  component: Schema.Literals([
    "Composer",
    "OpenThread",
    "InboxThreadDetail",
    "PullRequestPage",
    "ThreadViews",
  ]),
  key: Schema.NullOr(Schema.Union([Schema.String.check(Schema.isUUID()), DiagnosticPullRequest])),
  mounts: Schema.Int,
  windowMs: Schema.Int,
})

export const RendererError = Schema.TaggedStruct("RendererError", {
  kind: Schema.Literals(["error", "unhandledrejection"]),
  name: Schema.Literals([
    "TypeError",
    "RangeError",
    "SyntaxError",
    "ReferenceError",
    "DOMException",
    "Error",
    "NotAnError",
  ]),
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
})

export const RendererEvent = Schema.Union([Remounting, RendererError])

export type RendererEvent = typeof RendererEvent.Type

const id = Schema.String.check(Schema.isUUID())

const list = (item: Schema.Schema<string>) => {
  const valid = Schema.is(item)

  return Schema.String.check(Schema.makeFilter((value) => value.split(",").every(valid)))
}

const efforts = new Set(["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"])

export const diagnosticUnitFields = {
  pr: DiagnosticPullRequest,
  head: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)),
  thread_id: id,
  turn_id: id,
  tool: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]*$/)),
  caller_id: id,
  tool_failed: Schema.Boolean,
  harness: Schema.NullOr(AgentHarness),
  effort: Schema.NullOr(Schema.String.check(Schema.makeFilter((value) => efforts.has(value)))),
  sandbox_provider: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/))),
  clone: Schema.Literals(["new", "existing"]),
  prefetched: Schema.Boolean,
  checkout_ms: Schema.Number,
  agent_ms: Schema.Number,
  ending: Schema.Literals(["Done", "Failed", "Stopped", "CutOff", "Interrupted"]),
  delivery: Schema.Literals(["dispatched", "superseded", "failed", "pending"]),
  tool_calls: Schema.Number,
  failed_tool_calls: Schema.Number,
  ended_lookups: Schema.Number,
  to_dos_done: Schema.Number,
  subscriber: id,
  subjects: list(Schema.Union([id, DiagnosticPullRequest])),
  subscription_ids: list(id),
  kinds: list(EventKind),
}

const errorCode = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]+$/))

export const DiagnosticLine = Schema.Struct({
  format: Schema.Literal(DIAGNOSTIC_FORMAT),
  at: Schema.String.check(Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)),
  launch_id: id,
  source: Schema.Literals(["desktop", "backend", "agent-host", "renderer"]),
  level: Schema.Literals(["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"]),
  platform: Schema.String.check(Schema.isPattern(/^[a-z0-9]+-[a-z0-9_]+$/)),
  ...Struct.map(
    {
      ...diagnosticUnitFields,
      thread_id: Schema.NullOr(id),
      model_hash: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/))),
      trace_id: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{16}){1,2}$/i)),
      event: Schema.String,
      message: Schema.String,
      error: Schema.Struct({
        tag: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/)),
        code: Schema.optionalKey(Schema.Union([errorCode, Schema.Int])),
        reason: Schema.optionalKey(CheckoutRunReason),
      }),
      outcome: Schema.Literals(["success", "failure", "interrupted"]),
      duration_ms: Schema.Number,
      delay_ms: Schema.Number,
      "http.request.method": Schema.String,
      "http.route": Schema.String,
      "http.response.status_code": Schema.Int,
      "rpc.method": Schema.String,
      calls: Schema.Int,
      window_ms: Schema.Int,
      component: Remounting.fields.component,
      key: Remounting.fields.key,
      mounts: Schema.Int,
      kind: RendererError.fields.kind,
      line: Schema.Int,
      column: Schema.Int,
      exitCode: Schema.Int,
      helpLength: Schema.Int,
      missing: Schema.Array(Schema.String.check(Schema.isPattern(/^--[a-z-]+$/))),
    },
    Schema.optionalKey,
  ),
})
