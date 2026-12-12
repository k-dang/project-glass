import { definePlugin } from "vite-plus/lint/plugins"
import { architecture } from "./architecture.ts"
import { effectConcurrency } from "./effect-concurrency.ts"
import { effectRunners } from "./effect-runners.ts"
import { moduleCasing } from "./module-casing.ts"
import { testWaits } from "./test-waits.ts"
import { textSizes } from "./text-sizes.ts"
import { themeColors } from "./theme-colors.ts"

export default definePlugin({
  meta: { name: "glass" },
  rules: {
    architecture,
    "effect-concurrency": effectConcurrency,
    "effect-runners": effectRunners,
    "module-casing": moduleCasing,
    "test-waits": testWaits,
    "text-sizes": textSizes,
    "theme-colors": themeColors,
  },
})
