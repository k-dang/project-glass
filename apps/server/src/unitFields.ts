import { diagnosticUnitFields } from "@glass/contracts"
import { Predicate, Schema, Struct } from "effect"
import { createHash } from "node:crypto"

const fields = { ...diagnosticUnitFields, model: Schema.NullOr(Schema.String) }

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
