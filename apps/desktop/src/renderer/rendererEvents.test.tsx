// @vitest-environment happy-dom
import { Remounting } from "@glass/contracts"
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

it("reports what the renderer throws with nothing to catch it", async () => {
  const reported = mountReporter()

  window.dispatchEvent(new ErrorEvent("error", { error: new TypeError("x is undefined") }))

  expect(await reported()).toMatchObject([
    { kind: "error", name: "TypeError", message: "x is undefined" },
  ])
})
