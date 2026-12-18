import * as Contracts from "@glass/contracts"
import { Cause, Option, Predicate, Schema } from "effect"
import { constants } from "node:os"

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
  readonly code?: string | number
  readonly reason?: Contracts.CheckoutRunReason
}

export const diagnosticError = (cause: unknown): DiagnosticError | undefined => {
  try {
    const parsed = Cause.isCause(cause) ? cause : Cause.fail(cause)

    if (Cause.hasDies(parsed)) return { tag: "Defect" }

    const failure = Cause.findErrorOption(parsed)

    if (Option.isNone(failure)) return undefined

    const value = failure.value
    const tag = Predicate.hasProperty(value, "_tag") ? value._tag : undefined
    const code = Predicate.hasProperty(value, "code") ? value.code : undefined

    if (Predicate.isString(code) && Object.hasOwn(constants.errno, code))
      return { tag: "SystemError", code }

    if ((tag === "GitFailed" || tag === "CodexRequestFailed") && Predicate.isNumber(code))
      return { tag, code }

    if (!Predicate.isString(tag) || !tags.has(tag)) return { tag: "Unknown" }

    const reason = Predicate.hasProperty(value, "reason") ? value.reason : undefined

    return isReason(reason) ? { tag, reason } : { tag }
  } catch {
    return { tag: "Unknown" }
  }
}
