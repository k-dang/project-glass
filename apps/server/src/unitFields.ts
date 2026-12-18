import { AgentHarness, DiagnosticPullRequest, EventKind } from "@glass/contracts"
import { Predicate, Schema, Struct } from "effect"
import { createHash } from "node:crypto"
import type { Delivery } from "./ThreadTurns"

const id = Schema.String.check(Schema.isUUID())

const list = (item: Schema.Schema<string>) => {
  const valid = Schema.is(item)

  return Schema.String.check(Schema.makeFilter((value) => value.split(",").every(valid)))
}

const efforts = new Set(["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"])

const fields = {
  pr: DiagnosticPullRequest,
  head: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)),
  thread_id: id,
  turn_id: id,
  tool: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]*$/)),
  caller_id: id,
  tool_failed: Schema.Boolean,
  harness: Schema.NullOr(AgentHarness),
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String.check(Schema.makeFilter((value) => efforts.has(value)))),
  sandbox_provider: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/))),
  clone: Schema.Literals(["new", "existing"]),
  prefetched: Schema.Boolean,
  checkout_ms: Schema.Number,
  agent_ms: Schema.Number,
  ending: Schema.Literals(["Done", "Failed", "Stopped", "CutOff", "Interrupted"]),
  delivery: Schema.Literals([
    "dispatched",
    "superseded",
    "failed",
    "pending",
  ] as const satisfies ReadonlyArray<Delivery>),
  tool_calls: Schema.Number,
  failed_tool_calls: Schema.Number,
  ended_lookups: Schema.Number,
  to_dos_done: Schema.Number,
  subscriber: id,
  subjects: list(Schema.Union([id, DiagnosticPullRequest])),
  subscription_ids: list(id),
  kinds: list(EventKind),
}

export type UnitFields = {
  readonly [K in keyof typeof fields]?: (typeof fields)[K]["Type"] | undefined
}

export type RecordedFields = Partial<
  Record<Exclude<keyof UnitFields, "model"> | "model_hash", string | number | boolean | null>
>

const checks = Struct.keys(fields).map((key) => [key, Schema.is(fields[key])] as const)

export const projectUnit = (input: UnitFields): RecordedFields => {
  const output: RecordedFields = {}

  for (const [key, check] of checks) {
    const value = input[key]

    if (!check(value)) continue

    if (key === "model") {
      output.model_hash = Predicate.isString(value)
        ? createHash("sha256").update(value).digest("hex").slice(0, 16)
        : null
    } else output[key] = value
  }

  return output
}

export const traceId = (value: string | undefined) =>
  value !== undefined && /^(?:[a-f0-9]{16}){1,2}$/i.test(value) ? value : undefined

export type LiteralText<T extends string> = T extends string
  ? {} extends Record<T, never>
    ? never
    : T
  : never
