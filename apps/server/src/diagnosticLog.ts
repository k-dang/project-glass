import type { RendererEvent } from "@glass/contracts"
import { Cause, Context, Effect, type Logger, Match } from "effect"
import { type DiagnosticError, diagnosticError } from "./diagnosticError"
import type { LiteralText } from "./unitFields"

type LogFields = {
  readonly error?: DiagnosticError | undefined
  readonly exitCode?: number
  readonly helpLength?: number
  readonly missing?: ReadonlyArray<string>
  readonly source?: "renderer"
  readonly event?: RendererEvent["_tag"]
  readonly kind?: "error" | "unhandledrejection"
  readonly line?: number | undefined
  readonly column?: number | undefined
  readonly component?: string
  readonly key?: string | null
  readonly mounts?: number
  readonly window_ms?: number
}

interface Diagnostic {
  readonly message: string
  readonly fields: LogFields
}

const CurrentDiagnostic = Context.Reference<Diagnostic | undefined>(
  "@glass/server/CurrentDiagnostic",
  {
    defaultValue: () => undefined,
  },
)

const write = (level: "Info" | "Warn" | "Error", message: string, fields: LogFields = {}) =>
  Effect.logWithLevel(level)(message).pipe(
    Effect.annotateLogs(fields),
    Effect.provideService(CurrentDiagnostic, { message, fields }),
  )

export const diagnosticOf = (options: Logger.Options<unknown>): Diagnostic =>
  options.fiber.getRef(CurrentDiagnostic) ?? {
    message: "Unclassified log entry",
    fields: { error: diagnosticError(options.cause) },
  }

export const warn = <const Text extends string>(
  message: Text & LiteralText<NoInfer<Text>>,
  cause?: unknown,
) => write("Warn", message, { error: cause === undefined ? undefined : diagnosticError(cause) })

export const warnStorage = <const Action extends string>(
  action: Action & LiteralText<NoInfer<Action>>,
  cause: unknown,
) => write("Warn", `Couldn't ${action}`, { error: diagnosticError(cause) })

export const stopped = (cause: Cause.Cause<unknown>) =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.void
    : write("Error", "Stopped", { error: diagnosticError(cause) })

export const listening = (port: number) => write("Info", `Listening on http://127.0.0.1:${port}`)

export const piExited = (exitCode: number) =>
  write("Warn", "The pi CLI exited with an error", { exitCode })

export const restrictionsFailed = <const Flag extends string>(
  exitCode: number,
  helpLength: number,
  missing: ReadonlyArray<Flag & LiteralText<NoInfer<Flag>>>,
) => write("Warn", "Claude Code restrictions check failed", { exitCode, helpLength, missing })

const rendererLog = (event: RendererEvent) =>
  Match.valueTags(event, {
    Remounting: ({ component, key, mounts, windowMs }) =>
      write("Warn", "A renderer view keeps remounting", {
        source: "renderer",
        event: "Remounting",
        component,
        key,
        mounts,
        window_ms: windowMs,
      }),
    RendererError: ({ kind, name, line, column }) =>
      write("Error", "The renderer threw", {
        source: "renderer",
        event: "RendererError",
        kind,
        error: { tag: name },
        line,
        column,
      }),
  })

export const reportRendererEvents = (events: ReadonlyArray<RendererEvent>) =>
  Effect.forEach(events, rendererLog, { concurrency: 1, discard: true })
