import { configure } from "@testing-library/react"
import { afterEach } from "vite-plus/test"
import { toast } from "../src/renderer/components/ui/toast"
import { waitLimit } from "../../server/test/until.ts"
import { disposeRegistries } from "./registry"

configure({
  asyncUtilTimeout: waitLimit,
  defaultIgnore: "script, style, [data-slot=tooltip-content][hidden]",
})

afterEach(disposeRegistries)

afterEach(() => toast.dismiss())

if ("window" in globalThis) Object.assign(window, { glass: { testCopy: false } })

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
