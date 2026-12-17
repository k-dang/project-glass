// @vitest-environment happy-dom
import { Remounting, RendererError } from "@glass/contracts"
import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, it } from "vite-plus/test"
import { hold, next, testLayer, type HeldCall } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"
import { backendLayerAtom } from "./backend"
import { REMOUNT_LIMIT, useMountWatch, useRendererEvents } from "./rendererEvents"

afterEach(cleanup)

function Watched(props: { component: typeof Remounting.Type.component; id: string }) {
  useMountWatch(props.component, props.id)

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

  const cases = [
    { component: "OpenThread", id: "00000001-0000-4000-8000-000000000000", valid: true },
    { component: "PullRequestPage", id: "Octo-Org/hello-world#1", valid: true },
    { component: "PullRequestPage", id: "private_token/repo#0", valid: false },
    { component: "PullRequestPage", id: "https://github.com/o/r/pull/3?secret", valid: false },
  ] as const

  for (const { component, id } of cases)
    for (let mount = 0; mount < REMOUNT_LIMIT * 1.5; mount++)
      render(<Watched component={component} id={id} />).unmount()

  expect(await reported()).toEqual(
    cases.map(({ component, id, valid }) =>
      Remounting.make({ component, key: valid ? id : null, mounts: REMOUNT_LIMIT, windowMs: 5000 }),
    ),
  )
})

it("reports the kind and location of a failure without sending what was thrown", async () => {
  const reported = mountReporter()
  const error = new TypeError("private prompt", { cause: new Error("private credential") })
  error.name = "private model reply"
  error.stack = "private path"

  window.dispatchEvent(
    new ErrorEvent("error", {
      error,
      message: "private message",
      filename: "private filename",
      lineno: 42,
      colno: 7,
    }),
  )

  window.dispatchEvent(
    Object.assign(new Event("unhandledrejection"), {
      reason: "private rejection",
    }),
  )

  expect(await reported()).toEqual([
    RendererError.make({ kind: "error", name: "TypeError", line: 42, column: 7 }),
    RendererError.make({ kind: "unhandledrejection", name: "NotAnError" }),
  ])
})
