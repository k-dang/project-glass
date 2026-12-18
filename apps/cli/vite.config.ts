import { defineConfig } from "vite-plus"

export default defineConfig({
  pack: {
    entry: { glass: "src/main.ts" },
    platform: "node",
    target: "node24",
    format: "esm",
    deps: { onlyBundle: false },
    outputOptions: { codeSplitting: false },
  },
})
