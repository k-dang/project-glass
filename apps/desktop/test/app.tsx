import { RegistryContext } from "@effect/atom-react"
import { render } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { Effect } from "effect"
import type { ReactElement } from "react"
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

export const renderWithBackend = (element: ReactElement, backend: TestBackend = {}) => {
  const registry = renderedRegistry([[backendLayerAtom, testLayer(backend)]])

  render(<RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>)

  return {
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
