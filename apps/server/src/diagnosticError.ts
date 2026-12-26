import { Cause, Formatter, Option, Predicate } from "effect"

export interface DiagnosticError {
  readonly tag: string
  readonly message?: string
  readonly reason?: string
}

const ownText = (cause: unknown) => {
  if (Predicate.isString(cause)) return cause

  if (Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message))
    return cause.message

  return Formatter.formatJson(cause) ?? String(cause)
}

const textsOf = (cause: unknown, seen: Set<unknown>): ReadonlyArray<string> => {
  if (cause == null || seen.has(cause)) return []

  seen.add(cause)

  return [
    ownText(cause).trim(),
    ...(cause instanceof AggregateError
      ? cause.errors.flatMap((nested) => textsOf(nested, seen))
      : []),
    ...(Predicate.hasProperty(cause, "cause") ? textsOf(cause.cause, seen) : []),
  ]
}

export const describe = (cause: unknown) =>
  [...new Set(textsOf(cause, new Set()))].filter((text) => text !== "").join(": ")

const tagOf = (cause: unknown) => {
  if (Predicate.hasProperty(cause, "_tag") && Predicate.isString(cause._tag)) return cause._tag

  return Predicate.isError(cause) ? cause.name : "Unknown"
}

export const diagnosticError = (cause: Cause.Cause<unknown>): DiagnosticError | undefined => {
  if (Cause.hasDies(cause)) return { tag: "Defect", message: Cause.pretty(cause) }

  const failure = Cause.findErrorOption(cause)

  if (Option.isNone(failure)) return undefined

  const { value } = failure
  const message = describe(value)

  return {
    tag: tagOf(value),
    ...(message !== "" && { message }),
    ...(Predicate.hasProperty(value, "reason") &&
      Predicate.isString(value.reason) && { reason: value.reason }),
  }
}
