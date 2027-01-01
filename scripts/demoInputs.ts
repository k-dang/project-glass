import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { relative } from "node:path"
import type { Rolldown } from "vite-plus/pack"

export const DEMO_INPUTS = "demoInputs.txt"

const decidesSeed = (path: string) => path.startsWith("test/") || path.startsWith("src/migrations/")

export const fingerprintDemoInputs = (server: string): Rolldown.Plugin => ({
  name: "demo-inputs",
  generateBundle() {
    const inputs = Array.from(this.getModuleIds())
      .map((id) => ({ id, path: relative(server, id).replaceAll("\\", "/") }))
      .filter(({ path }) => decidesSeed(path))
      .toSorted((a, b) => a.path.localeCompare(b.path))

    const hash = createHash("sha256")

    for (const { id, path } of inputs) hash.update(`\0${path}\0`).update(readFileSync(id))

    this.emitFile({ type: "asset", fileName: DEMO_INPUTS, source: hash.digest("hex") })
  },
})
