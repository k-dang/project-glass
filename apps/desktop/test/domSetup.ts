import { IDBFactory } from "fake-indexeddb"
import { cleanup, configure } from "@testing-library/react"
import { toast } from "@ui-sdk/react/toast"
import { afterEach, beforeEach } from "vite-plus/test"
import { waitLimit } from "../../server/test/until.ts"

configure({
  asyncUtilTimeout: waitLimit,
  defaultIgnore: "script, style, [data-slot=tooltip-content][hidden]",
})

// WARNING: Load the registry before adding cleanup. Hooks run in reverse, and disposal must follow the unmount.
await import("./registry")

afterEach(cleanup)

afterEach(() => toast.dismiss())

Object.assign(window, { glass: { testCopy: false } })

beforeEach(() => {
  Object.assign(globalThis, { indexedDB: new IDBFactory() })
  Object.assign(window.glass, { outboxScope: "test" })
})

if (!("startViewTransition" in document))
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
