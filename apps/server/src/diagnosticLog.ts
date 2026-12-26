import type { RendererEvent } from "@glass/contracts"
import { Cause, Effect, Match } from "effect"

export const warn = (message: string, cause?: unknown) =>
  cause === undefined
    ? Effect.logWarning(message)
    : Effect.logWarning(message, Cause.isCause(cause) ? cause : Cause.fail(cause))

export const stopped = (cause: Cause.Cause<unknown>) =>
  Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError("Stopped", cause)

export const listening = (port: number) => Effect.logInfo(`Listening on http://127.0.0.1:${port}`)

const rendererLog = (event: RendererEvent) =>
  Match.valueTags(event, {
    Remounting: ({ component, key, mounts, windowMs }) =>
      Effect.logWarning("A renderer view keeps remounting").pipe(
        Effect.annotateLogs({
          source: "renderer",
          event: "Remounting",
          component,
          key,
          mounts,
          window_ms: windowMs,
        }),
      ),
    RendererError: ({ kind, name, message, stack }) =>
      Effect.logError("The renderer threw").pipe(
        Effect.annotateLogs({
          source: "renderer",
          event: "RendererError",
          kind,
          error: { tag: name, message },
          stack,
        }),
      ),
  })

export const reportRendererEvents = (events: ReadonlyArray<RendererEvent>) =>
  Effect.forEach(events, rendererLog, { concurrency: 1, discard: true })
