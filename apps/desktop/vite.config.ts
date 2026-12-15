import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"
import type { UserConfig } from "vite-plus/pack"
import { reportBuild } from "../../scripts/reportBuild"
import { workerCap } from "../../scripts/testWorkers"

const devBuild = process.env["GLASS_DESKTOP_OUT_DIR"]

// WARNING: Sandboxed Electron preloads must be one CommonJS file: they can't load ESM or other files, shared chunks included.
const bundle = (name: string): UserConfig => ({
  entry: { index: `src/${name}/index.ts` },
  format: "cjs",
  platform: "node",
  target: "node24",
  outDir: `${devBuild ?? "dist"}/${name}`,
  plugins: reportBuild(devBuild, name, name + "/"),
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
    ...workerCap,
    sequence: { shuffle: true },
  },
})
