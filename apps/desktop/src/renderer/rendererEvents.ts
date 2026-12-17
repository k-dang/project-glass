import { burstCounter, Remounting, RendererError, type RendererEvent } from "@glass/contracts"
import { Predicate, Schema } from "effect"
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

const isMountKey = Schema.is(Remounting.fields.key)

export function useMountWatch(component: typeof Remounting.Type.component, key: string | null) {
  useEffect(() => {
    if (remounting(`${component} ${key}`, performance.now()))
      report(
        Remounting.make({
          component,
          key: isMountKey(key) ? key : null,
          mounts: REMOUNT_LIMIT,
          windowMs: REMOUNT_WINDOW_MS,
        }),
      )
  }, [component, key])
}

const errorName = (event: ErrorEvent | PromiseRejectionEvent): typeof RendererError.Type.name => {
  try {
    const thrown: unknown = "reason" in event ? event.reason : event.error

    if (thrown instanceof TypeError) return "TypeError"

    if (thrown instanceof RangeError) return "RangeError"

    if (thrown instanceof SyntaxError) return "SyntaxError"

    if (thrown instanceof ReferenceError) return "ReferenceError"

    if (thrown instanceof DOMException) return "DOMException"

    return Predicate.isError(thrown) ? "Error" : "NotAnError"
  } catch {
    return "NotAnError"
  }
}

const onError = (event: ErrorEvent) =>
  report(
    RendererError.make({
      kind: "error",
      name: errorName(event),
      line: event.lineno,
      column: event.colno,
    }),
  )

const onRejection = (event: PromiseRejectionEvent) =>
  report(RendererError.make({ kind: "unhandledrejection", name: errorName(event) }))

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
