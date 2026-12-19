import { RegistryProvider } from "@effect/atom-react"
import { WorkerPoolContextProvider, type WorkerPoolOptions } from "@pierre/diffs/react"
// oxlint-disable-next-line import/default -- Vite builds `?worker` imports into a worker constructor the import plugin can't see.
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { codeThemeFor, CodeThemeSync } from "./codeTheme"
import { Root } from "./Root"
import { applyAppearance, savedAppearance } from "./theme"
import "./styles.css"

const poolOptions: WorkerPoolOptions = {
  workerFactory: () => new DiffsWorker(),
  poolSize: Math.min(3, Math.max(1, navigator.hardwareConcurrency - 1)),
  totalASTLRUCacheSize: 50,
}

const appearance = savedAppearance()

void applyAppearance(appearance)

const root = document.getElementById("root")

if (root === null) throw new Error("The page has no #root element")

createRoot(root).render(
  <StrictMode>
    <WorkerPoolContextProvider
      poolOptions={poolOptions}
      highlighterOptions={{ theme: codeThemeFor(appearance.theme) }}
    >
      <RegistryProvider>
        <CodeThemeSync />
        <Root />
      </RegistryProvider>
    </WorkerPoolContextProvider>
  </StrictMode>,
)
