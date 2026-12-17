import { RegistryContext, useAtomMount } from "@effect/atom-react"
import { RouterProvider } from "@tanstack/react-router"
import { useContext, useState } from "react"
import { useRendererEvents } from "./rendererEvents"
import { createAppRouter } from "./routes"
import { threadCleanupAtom } from "./threadCleanup"

export function App() {
  const registry = useContext(RegistryContext)
  const [router] = useState(() => createAppRouter(registry))

  useRendererEvents()
  useAtomMount(threadCleanupAtom)

  return <RouterProvider router={router} />
}
