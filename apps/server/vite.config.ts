import { randomUUID } from "node:crypto"
import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"
import { Rolldown } from "vite-plus/pack"

const devBuild = process.env["GLASS_DEV_SERVER_BUILD"]

const reportBuild = (job: string): Rolldown.Plugin[] => {
  if (!devBuild) return []

  return [
    {
      name: `dev-${job}-ready`,
      buildStart() {
        // WARNING: A config reload replaces the plugin but --no-clean keeps the previous build's markers.
        for (const file of readdirSync(devBuild)) {
          if (file.startsWith(`${job}-`) && file.endsWith(".ready"))
            rmSync(join(devBuild, file), { force: true })
        }
      },
      writeBundle(_, bundle) {
        // WARNING: --no-clean leaves obsolete chunks beside the current build. Publish only this job's files.
        const marker = join(devBuild, `${job}-${randomUUID()}`)
        writeFileSync(marker, Object.keys(bundle).join("\n"))
        renameSync(marker, marker + ".ready")
      },
    },
  ]
}

const node = {
  format: "esm",
  platform: "node",
  target: "node24",
  sourcemap: true,
  deps: { onlyBundle: false },
} as const

const piExtensions = new Map([["virtual:pi-review-tools", "src/agentHost/piReviewTools.ts"]])

const piExtensionSources = {
  name: "pi-extension-sources",
  resolveId: (id: string) => (piExtensions.has(id) ? `\0${id}` : null),
  load: async (id: string) => {
    const entry = id.startsWith("\0") ? piExtensions.get(id.slice(1)) : undefined

    if (entry === undefined) return null

    const { output } = await Rolldown.build({
      input: fileURLToPath(new URL(entry, import.meta.url)),
      platform: "node",
      write: false,
      output: { format: "esm", codeSplitting: false },
    })

    return `export default ${JSON.stringify(output[0].code)}`
  },
}

const agentHost = (
  outDir: string,
  entry: Record<string, string> = { agentHost: "src/agentHost.ts" },
) => ({
  ...node,
  entry,
  outDir,
  outputOptions: { codeSplitting: false } as const,
  plugins: [piExtensionSources, ...reportBuild("host")],
})

const backend = process.env["GLASS_PACK_BACKEND"]

export default defineConfig({
  pack: [
    ...(backend === "fake"
      ? []
      : [
          {
            ...node,
            entry: { bin: "src/bin.ts", sqlReadWorker: "src/sqlReadWorker.ts" },
            plugins: reportBuild("backend"),
            outDir: "dist",
          },
          agentHost("dist"),
        ]),
    ...(backend === "real"
      ? []
      : [
          {
            ...node,
            entry: {
              bin: "src/bin.ts",
              fakeBackend: "test/fakeBackend.ts",
              serveDemoWorkspace: "test/serveDemoWorkspace.ts",
              fakeSandboxProvider: "test/fakeSandboxProvider.ts",
              sqlReadWorker: "src/sqlReadWorker.ts",
            },
            outDir: "dist-fake",
            plugins: reportBuild("backend"),
            // WARNING: @octokit/graphql-schema reads ../schema.json relative to its own module, which breaks once bundled.
            deps: { ...node.deps, neverBundle: ["@octokit/graphql-schema"] },
          },
          agentHost("dist-fake"),
        ]),
    ...(process.env["GLASS_PACK_TEST_HOST"] === "1"
      ? [agentHost("dist-test", { scriptedAgentHost: "test/scriptedAgentHost.ts" })]
      : []),
  ],
  plugins: [piExtensionSources],
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    testTimeout: 30_000,
    sequence: { shuffle: true },
    silent: "passed-only",
    globalSetup: ["test/buildBundles.ts", "test/isolateHome.ts"],
  },
})
