import { defineConfig } from "vite-plus"

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["playCase.test.ts"],
    testTimeout: 900_000,
    hookTimeout: 120_000,
    globalSetup: ["../../apps/server/test/isolateHome.ts"],
  },
})
