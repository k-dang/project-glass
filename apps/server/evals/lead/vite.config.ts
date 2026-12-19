import { defineConfig } from "vite-plus"

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["playCase.test.ts"],
    testTimeout: 3_600_000,
    hookTimeout: 120_000,
    globalSetup: ["../../test/isolateHome.ts"],
  },
})
