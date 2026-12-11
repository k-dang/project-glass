import { RegistryContext } from "@effect/atom-react"
import { RouterProvider } from "@tanstack/react-router"
import { useContext, useState } from "react"
import { useRendererEvents } from "./rendererEvents"
import { createAppRouter } from "./routes"

export function App() {
  const registry = useContext(RegistryContext)
  const [router] = useState(() => createAppRouter(registry))

  useRendererEvents()

  return <RouterProvider router={router} />
}
