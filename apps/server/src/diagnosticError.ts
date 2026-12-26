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

export const describe = (cause: unknown) => {
  const seen = new Set<unknown>()
  const texts = new Set<string>()
  let current = cause

  do {
    seen.add(current)
    texts.add(ownText(current).trim())
    current = Predicate.hasProperty(current, "cause") ? current.cause : undefined
  } while (current != null && !seen.has(current))

  return [...texts].filter((text) => text !== "").join(": ")
}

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
