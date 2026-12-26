// @vitest-environment happy-dom
import { Remounting, RendererError } from "@glass/contracts"
import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, it } from "vite-plus/test"
import { hold, next, testLayer, type HeldCall } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"
import { backendLayerAtom } from "./backend"
import { REMOUNT_LIMIT, useMountWatch, useRendererEvents } from "./rendererEvents"

afterEach(cleanup)

function Watched(props: { threadId: string }) {
  useMountWatch("Watched", props.threadId)

  return null
}

function Reporter() {
  useRendererEvents()

  return null
}

const mountReporter = () => {
  const reports: Array<HeldCall<"ReportRendererEvents">> = []
  const backend = testLayer({ handlers: { ReportRendererEvents: hold(reports) } })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <Reporter />
    </RegistryProvider>,
  )

  return async () => {
    const report = await next(reports)
    report.proceed()

    return report.payload.events
  }
}

it("reports a view that keeps remounting, once, with its key", async () => {
  const reported = mountReporter()

  for (let mount = 0; mount < REMOUNT_LIMIT * 1.5; mount++)
    render(<Watched threadId="thread-1" />).unmount()

  render(<Watched threadId="thread-2" />)

  expect(await reported()).toEqual([
    Remounting.make({
      component: "Watched",
      key: "thread-1",
      mounts: REMOUNT_LIMIT,
      windowMs: 5000,
    }),
  ])
})

it("reports the name, message and stack of what the renderer throws", async () => {
  const reported = mountReporter()
  const error = new TypeError("x is undefined")

  window.dispatchEvent(new ErrorEvent("error", { error, message: "Uncaught TypeError" }))
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "gone" }))

  expect(await reported()).toEqual([
    RendererError.make({
      kind: "error",
      name: "TypeError",
      message: "x is undefined",
      stack: error.stack ?? null,
    }),
    RendererError.make({
      kind: "unhandledrejection",
      name: "NotAnError",
      message: '"gone"',
      stack: null,
    }),
  ])
})
