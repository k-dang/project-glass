import { definePlugin } from "vite-plus/lint/plugins"
import { architecture } from "./architecture.ts"
import { backendRestarts } from "./backend-restarts.ts"
import { effectConcurrency } from "./effect-concurrency.ts"
import { effectRunners } from "./effect-runners.ts"
import { moduleCasing } from "./module-casing.ts"
import { pageRestyles } from "./page-restyles.ts"
import { sharedButtons } from "./shared-buttons.ts"
import { testWaits } from "./test-waits.ts"
import { textSizes } from "./text-sizes.ts"
import { themeColors } from "./theme-colors.ts"

export default definePlugin({
  meta: { name: "glass" },
  rules: {
    architecture,
    "backend-restarts": backendRestarts,
    "effect-concurrency": effectConcurrency,
    "effect-runners": effectRunners,
    "module-casing": moduleCasing,
    "page-restyles": pageRestyles,
    "shared-buttons": sharedButtons,
    "test-waits": testWaits,
    "text-sizes": textSizes,
    "theme-colors": themeColors,
  },
})
