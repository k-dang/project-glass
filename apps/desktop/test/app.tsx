import { RegistryContext } from "@effect/atom-react"
import { render } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { Effect } from "effect"
import type { ReactElement } from "react"
import { afterAll, vi } from "vite-plus/test"
import { Toaster } from "../src/renderer/components/ui/toast"
import { App } from "../src/renderer/App"
import { backendLayerAtom } from "../src/renderer/backend"
import { renderedRegistry } from "./registry"
import {
  type Client,
  callBackend,
  type BackendServices,
  type TestBackend,
  testLayer,
} from "./testBackend"

await Promise.all([
  import("../src/renderer/ActivityLogPage"),
  import("../src/renderer/CheckInPage"),
  import("../src/renderer/Inbox"),
  import("../src/renderer/NewThread"),
  import("../src/renderer/PullRequestListPage"),
  import("../src/renderer/PullRequestPage"),
  import("../src/renderer/Settings"),
  import("../src/renderer/Threads"),
  import("../src/renderer/ToDos"),
])

afterAll(() => vi.dynamicImportSettled())

export const renderWithBackend = (element: ReactElement, backend: TestBackend = {}) => {
  const registry = renderedRegistry([[backendLayerAtom, testLayer(backend)]])

  render(<RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>)

  return {
    registry,
    user: userEvent.setup(),
    call: <A,>(use: (client: Client) => Effect.Effect<A, unknown, BackendServices>) =>
      callBackend(registry, use),
  }
}

export const mountApp = (backend: TestBackend = {}, path?: string) => {
  if (path !== undefined) window.history.replaceState(null, "", `#${path}`)

  return renderWithBackend(
    <>
      <App />
      <Toaster />
    </>,
    backend,
  )
}
