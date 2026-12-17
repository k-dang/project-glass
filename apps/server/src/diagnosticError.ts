import * as Contracts from "@glass/contracts"
import { Cause, Option, Predicate, Schema } from "effect"

const publicErrors = Object.entries(Contracts).flatMap(([name, definition]) =>
  Predicate.isFunction(definition) && Predicate.isError(definition.prototype) ? [name] : [],
)

const tags = new Set<string>([
  ...publicErrors,
  "AgentFailure",
  "AlreadyWaiting",
  "ChangesFailed",
  "CheckInRefused",
  "CheckoutFailure",
  "CheckoutRunFailure",
  "CodexNotInstalled",
  "CodexRequestFailed",
  "CodexStopped",
  "CommentGone",
  "ConfigError",
  "DocError",
  "GitFailed",
  "GitHubRequestPaused",
  "GlassToolFailure",
  "HostReplaced",
  "HostThreadError",
  "HttpClientError",
  "HttpServerError",
  "IncompatibleHost",
  "MissingLogin",
  "NoCapacity",
  "OAuthPageError",
  "OAuthRedirectError",
  "OAuthRegistrationError",
  "OAuthTokenError",
  "PlatformError",
  "ReattachTimedOut",
  "RemovalRefused",
  "ReportRefused",
  "RepositoryMissing",
  "RpcClientError",
  "SandboxGone",
  "SchemaError",
  "SqlError",
  "TimeoutError",
  "TurnFailure",
  "VisualizationRefused",
])

const isReason = Schema.is(Contracts.CheckoutRunReason)

export interface DiagnosticError {
  readonly tag: string
  readonly reason?: Contracts.CheckoutRunReason
}

export const diagnosticError = (cause: Cause.Cause<unknown>): DiagnosticError | undefined => {
  if (Cause.hasDies(cause)) return { tag: "Defect" }

  const failure = Cause.findErrorOption(cause)

  if (Option.isNone(failure)) return undefined

  const value = failure.value

  try {
    const tag = Predicate.hasProperty(value, "_tag") ? value._tag : undefined

    if (!Predicate.isString(tag) || !tags.has(tag)) return { tag: "Unknown" }

    const reason = Predicate.hasProperty(value, "reason") ? value.reason : undefined

    return isReason(reason) ? { tag, reason } : { tag }
  } catch {
    return { tag: "Unknown" }
  }
}
