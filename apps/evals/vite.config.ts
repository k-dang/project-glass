import { defineConfig } from "vite-plus"

export default defineConfig({
  pack: {
    entry: { leadEvalHost: "lead/host.ts" },
    format: "esm",
    platform: "node",
    target: "node24",
    outDir: "dist",
    deps: { onlyBundle: false },
    outputOptions: { codeSplitting: false },
  },
})
