import { randomUUID } from "node:crypto"
import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { isAbsolute, join, normalize } from "node:path"
import type { Rolldown } from "vite-plus/pack"
import { configuration } from "./devBuild.ts"

export const reportBuild = (
  devBuild: string | undefined,
  job: string,
  prefix = "",
): Rolldown.Plugin[] => {
  if (!devBuild) return []

  const config = configuration(process.cwd())
  let started: number

  return [
    {
      name: `dev-${job}-ready`,
      buildStart() {
        started = Date.now()

        // WARNING: A config reload replaces the plugin but --no-clean keeps the previous build's markers.
        for (const file of readdirSync(devBuild)) {
          if (file.startsWith(`${job}-`) && file.endsWith(".ready"))
            rmSync(join(devBuild, file), { force: true })
        }
      },
      writeBundle(_, bundle) {
        // WARNING: --no-clean leaves obsolete chunks beside the current build. Publish only this job's files.
        const inputs = Array.from(this.getModuleIds()).filter(
          (id) => !id.includes("node_modules") && isAbsolute(id),
        )

        const marker = join(devBuild, `${job}-${randomUUID()}`)
        writeFileSync(
          marker,
          JSON.stringify({
            config,
            started,
            inputs: inputs.map((id) => normalize(id)),
            outputs: Object.keys(bundle).map((name) => prefix + name),
          }),
        )
        renameSync(marker, marker + ".ready")
      },
    },
  ]
}
