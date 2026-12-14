import { configure } from "@testing-library/react"
import { prepareAnnouncements } from "@ui-sdk/core"
import { afterEach } from "vite-plus/test"
import { toast } from "../src/renderer/components/ui/toast"
import { waitLimit } from "../../server/test/until.ts"
import { disposeRegistries } from "./registry"

configure({
  asyncUtilTimeout: waitLimit,
  defaultIgnore: "script, style, [data-slot=tooltip-content][hidden], [data-ui-sdk-announcer]",
})

afterEach(disposeRegistries)

afterEach(() => toast.dismiss())

// WARNING: ui-sdk's screen reader announcers stay on the body as an empty role="alert" and role="status", which would answer any unscoped alert query. They're made here, before any test, because one made during a render is still visible to the query that follows it.
const hideAnnouncers = () => {
  for (const announcer of document.querySelectorAll("[data-ui-sdk-announcer]"))
    announcer.setAttribute("aria-hidden", "true")
}

if ("document" in globalThis) {
  prepareAnnouncements(document)
  hideAnnouncers()
  new MutationObserver(hideAnnouncers).observe(document.body, { childList: true })
}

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
