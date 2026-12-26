import { burstCounter, Remounting, RendererError, type RendererEvent } from "@glass/contracts"
import { Formatter, Predicate } from "effect"
import { useEffect } from "react"
import { Backend, useBackendRuntime } from "./backend"

export const REMOUNT_LIMIT = 10

const REMOUNT_WINDOW_MS = 5000

const FLUSH_EVERY_MS = 2000

const MAX_PENDING = 100

const pending: Array<RendererEvent> = []

const report = (event: RendererEvent) => {
  if (pending.length < MAX_PENDING) pending.push(event)
}

const remounting = burstCounter(REMOUNT_LIMIT, REMOUNT_WINDOW_MS)

export function useMountWatch(component: string, key: string | null) {
  useEffect(() => {
    if (remounting(`${component} ${key}`, performance.now()))
      report(
        Remounting.make({ component, key, mounts: REMOUNT_LIMIT, windowMs: REMOUNT_WINDOW_MS }),
      )
  }, [component, key])
}

const errorOf = (kind: typeof RendererError.Type.kind, cause: unknown, described: string) =>
  Predicate.isError(cause)
    ? RendererError.make({
        kind,
        name: cause.name,
        message: cause.message,
        stack: cause.stack ?? null,
      })
    : RendererError.make({ kind, name: "NotAnError", message: described, stack: null })

const onError = (event: ErrorEvent) => report(errorOf("error", event.error, event.message))

const onRejection = (event: PromiseRejectionEvent) =>
  report(errorOf("unhandledrejection", event.reason, Formatter.format(event.reason)))

export function useRendererEvents() {
  const runtime = useBackendRuntime()

  useEffect(() => {
    window.addEventListener("error", onError)
    window.addEventListener("unhandledrejection", onRejection)

    const flushing = setInterval(() => {
      if (pending.length === 0) return

      const events = pending.splice(0)
      void runtime.runPromiseExit(
        Backend.use((backend) => backend.ReportRendererEvents({ events })),
      )
    }, FLUSH_EVERY_MS)

    return () => {
      window.removeEventListener("error", onError)
      window.removeEventListener("unhandledrejection", onRejection)
      clearInterval(flushing)
    }
  }, [runtime])
}
