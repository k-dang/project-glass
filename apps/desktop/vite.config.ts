import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"
import type { Rolldown, UserConfig } from "vite-plus/pack"
import { reportBuild } from "../../scripts/reportBuild"
import { BalancedSequencer } from "../../scripts/testSequencer"
import { workerCap } from "../../scripts/testWorkers"

const devBuild = process.env["GLASS_DESKTOP_OUT_DIR"]

type DesktopBundle = "main" | "preload" | "browserPreload"

const checkBundle = (part: DesktopBundle): Rolldown.Plugin => ({
  name: "glass-desktop-" + part,
  generateBundle(options, bundle) {
    const chunks = Object.values(bundle).filter((file) => file.type === "chunk")
    const entry = chunks.find((chunk) => chunk.isEntry)

    if (entry === undefined) this.error(`Missing ${part} entry`)

    if (part !== "main") {
      if (
        entry.fileName !== "index.cjs" ||
        options.format !== "cjs" ||
        chunks.length !== 1 ||
        entry.dynamicImports.length !== 0 ||
        entry.imports.some((id) => id !== "electron")
      ) {
        this.error(`The sandboxed ${part} must be one CommonJS file that loads only Electron`)
      }

      return
    }

    const visited = new Set<string>()

    const visit = (fileName: string): void => {
      if (visited.has(fileName)) return
      visited.add(fileName)
      const chunk = bundle[fileName]
      const ids = chunk?.type === "chunk" ? chunk.moduleIds : [fileName]

      const effect = ids.find((id) =>
        /(?:^|[/\\]node_modules[/\\])(?:@effect[/\\]|effect(?:[/\\]|$))/.test(id),
      )

      if (effect !== undefined)
        this.error(`Glass's main entry loads Effect before the window is ready via ${effect}`)

      if (chunk?.type === "chunk") for (const name of chunk.imports) visit(name)
    }

    visit(entry.fileName)
  },
})

const bundle = (name: DesktopBundle): UserConfig => ({
  entry: { index: `src/${name}/index.ts` },
  format: "cjs",
  platform: "node",
  target: "node24",
  outDir: `${devBuild ?? "dist"}/${name}`,
  plugins: [checkBundle(name), ...reportBuild(devBuild, name, name + "/")],
  clean: false,
  sourcemap: true,
  checks: { legacyCjs: false },
  deps: { neverBundle: ["electron"], onlyBundle: false },
})

export default defineConfig({
  plugins: [react({ compiler: true }), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src/renderer", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    warmup: { clientFiles: ["./src/renderer/main.tsx"] },
  },
  build: { outDir: "dist/renderer", sourcemap: true },
  pack: [bundle("main"), bundle("preload"), bundle("browserPreload")],
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    globalSetup: ["../server/test/isolateHome.ts", "../server/test/migratedDatabase.ts"],
    setupFiles: ["test/setup.ts"],
    testTimeout: 30_000,
    execArgv: ["--max-old-space-size=384"],
    ...workerCap,
    sequence: { shuffle: true, sequencer: BalancedSequencer },
  },
})
