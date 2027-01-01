import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"
import { Rolldown } from "vite-plus/pack"
import { fingerprintDemoInputs } from "../../scripts/demoInputs"
import { reportBuild } from "../../scripts/reportBuild"
import { BalancedSequencer } from "../../scripts/testSequencer"
import { workerCap } from "../../scripts/testWorkers"

const devBuild = process.env["GLASS_DEV_SERVER_BUILD"]

const node = {
  format: "esm",
  platform: "node",
  target: "node24",
  sourcemap: true,
  deps: { onlyBundle: false },
} as const

const reviewTools = "virtual:pi-review-tools"

const resolvedReviewTools = "\0" + reviewTools

const piExtensionSources = {
  name: "pi-extension-sources",
  resolveId: {
    filter: { id: new RegExp("^" + reviewTools + "$") },
    handler: () => resolvedReviewTools,
  },
  load: {
    filter: { id: new RegExp("^" + resolvedReviewTools + "$") },
    async handler() {
      const { output } = await Rolldown.build({
        input: fileURLToPath(new URL("src/agentHost/piReviewTools.ts", import.meta.url)),
        platform: "node",
        write: false,
        output: { format: "esm", codeSplitting: false },
      })

      return `export default ${JSON.stringify(output[0].code)}`
    },
  },
}

const host = { agentHost: "src/agentHost.ts" }

const worker = { sqlReadWorker: "src/sqlReadWorker.ts" }

const agentHost = (outDir: string, entry: Record<string, string>) => ({
  ...node,
  entry,
  outDir,
  outputOptions: { codeSplitting: false } as const,
  plugins: [piExtensionSources, ...reportBuild(devBuild, "host")],
})

const stableBackendChunks = { chunkFileNames: "[name].mjs" }

const bundles = () => {
  if (process.env["GLASS_PACK_TEST"] === "1")
    return [
      agentHost("dist-test", host),
      agentHost("dist-test", { scriptedAgentHost: "test/scriptedAgentHost.ts" }),
      { ...node, entry: worker, outDir: "dist-test" },
    ]

  return [
    {
      ...node,
      entry: { bin: "src/bin.ts", ...worker },
      outputOptions: stableBackendChunks,
      plugins: reportBuild(devBuild, "backend"),
      outDir: "dist",
    },
    agentHost("dist", host),
    ...(!devBuild || process.env["GLASS_DEV_DEMO"] === "1"
      ? [
          {
            ...node,
            entry: {
              serveDemoWorkspace: "test/serveDemoWorkspace.ts",
              fakeSandboxProvider: "test/fakeSandboxProvider.ts",
            },
            outDir: "dist-demo",
            plugins: [fingerprintDemoInputs(import.meta.dirname), ...reportBuild(devBuild, "demo")],
            deps: { ...node.deps, neverBundle: ["@octokit/graphql-schema"] },
          },
        ]
      : []),
  ]
}

export default defineConfig({
  pack: bundles(),
  plugins: [piExtensionSources],
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    isolate: false,
    testTimeout: 30_000,
    ...workerCap,
    sequence: { shuffle: true, sequencer: BalancedSequencer },
    silent: "passed-only",
    setupFiles: [
      "test/restoreEnv.ts",
      ...(process.platform === "win32" ? ["test/gitDiagnostics.ts"] : []),
    ],
    globalSetup: ["test/buildBundles.ts", "test/isolateHome.ts", "test/migratedDatabase.ts"],
  },
})
