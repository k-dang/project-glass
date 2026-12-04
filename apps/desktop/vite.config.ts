import babel from "@rolldown/plugin-babel"
import tailwindcss from "@tailwindcss/vite"
import react, { reactCompilerPreset } from "@vitejs/plugin-react"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"
import type { UserConfig } from "vite-plus/pack"

// WARNING: Sandboxed Electron preloads must be one CommonJS file: they can't load ESM or other files, shared chunks included.
const bundle = (name: string): UserConfig => ({
  entry: { index: `src/${name}/index.ts` },
  format: "cjs",
  platform: "node",
  target: "node24",
  outDir: `dist/${name}`,
  clean: false,
  sourcemap: true,
  checks: { legacyCjs: false },
  deps: { neverBundle: ["electron"], onlyBundle: false },
})

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src/renderer", import.meta.url)) } },
  server: { host: "127.0.0.1", strictPort: true },
  build: { outDir: "dist/renderer", sourcemap: true },
  pack: [bundle("main"), bundle("preload"), bundle("browserPreload")],
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
    testTimeout: 30_000,
    sequence: { shuffle: true },
  },
})
