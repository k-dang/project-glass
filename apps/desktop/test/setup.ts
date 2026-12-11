import { configure } from "@testing-library/react"
import { afterEach } from "vite-plus/test"
import { toast } from "../src/renderer/components/ui/toast"
import { disposeRegistries } from "./registry"

configure({
  asyncUtilTimeout: 25_000,
  defaultIgnore: "script, style, [data-slot=tooltip-content][hidden], [data-ui-sdk-announcer]",
})

afterEach(disposeRegistries)

afterEach(() => toast.dismiss())

// WARNING: ui-sdk's screen reader announcers stay on the body as an empty role="alert" and role="status", which would answer any unscoped alert query.
if ("document" in globalThis)
  new MutationObserver(() => {
    for (const announcer of document.querySelectorAll("[data-ui-sdk-announcer]"))
      announcer.setAttribute("aria-hidden", "true")
  }).observe(document.body, { childList: true })

if ("document" in globalThis && !("startViewTransition" in document))
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: (options: StartViewTransitionOptions) => {
      const updateCallbackDone = Promise.resolve().then(() => options.update?.())
      const finished = updateCallbackDone.then(() => undefined)

      return {
        updateCallbackDone,
        ready: finished,
        finished,
        skipTransition: () => {},
        types: new Set(),
      }
    },
  })

if (!("requestIdleCallback" in globalThis)) {
  globalThis.requestIdleCallback = (callback) =>
    window.setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 0 }))
  globalThis.cancelIdleCallback = (handle) => window.clearTimeout(handle)
}
