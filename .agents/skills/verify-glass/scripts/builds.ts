import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configuration, inputs } from "../../../../scripts/devBuild.ts"
import { demoDir } from "../../../../scripts/pinBuild.ts"

const names = ["server", "desktop"] as const

type App = (typeof names)[number]

export type Builds = Record<App, string | undefined>

const apps: Record<App, { label: string; sources: string[]; outputs: string[] }> = {
  server: {
    label: "Server build",
    sources: ["src", "test"],
    outputs: ["apps/server/dist", demoDir],
  },
  desktop: {
    label: "Desktop build",
    sources: ["src", "index.html"],
    outputs: ["apps/desktop/dist"],
  },
}

const byApp = <T>(value: (app: App) => T): Record<App, T> => ({
  server: value("server"),
  desktop: value("desktop"),
})

const stampFile = (root: string, app: App) => join(root, ".verify", "builds", app)

const fingerprint = (root: string, app: App) => {
  const dir = join(root, "apps", app)

  return inputs(dir, apps[app].sources, configuration(dir))
}

const built = (root: string, app: App) => {
  const stamp = statSync(stampFile(root, app), { throwIfNoEntry: false })

  if (!stamp) return undefined

  const untouched = apps[app].outputs.every((output) => {
    const dir = join(root, output)

    if ((statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > stamp.mtimeMs)
      return false

    return readdirSync(dir, { recursive: true, withFileTypes: true }).every(
      (entry) => statSync(join(entry.parentPath, entry.name)).mtimeMs <= stamp.mtimeMs,
    )
  })

  return untouched ? readFileSync(stampFile(root, app), "utf8") : undefined
}

export const currentBuilds = (root: string): Builds => byApp((app) => built(root, app))

export const buildApps = (root: string): Builds => {
  const wanted = byApp((app) => fingerprint(root, app))
  const current = currentBuilds(root)
  const stale = names.filter((app) => current[app] !== wanted[app])

  if (stale.length) {
    console.log(`Building ${stale.join(" and ")}...`)

    const build = spawnSync(
      "pnpm",
      [...stale.flatMap((app) => ["--filter", `./apps/${app}`]), "build"],
      { cwd: root, stdio: "inherit", shell: process.platform === "win32" },
    )

    if (build.status !== 0) throw new Error("pnpm build failed")

    mkdirSync(join(root, ".verify", "builds"), { recursive: true })

    for (const app of stale) writeFileSync(stampFile(root, app), wanted[app])
  }

  return wanted
}

export const checkBuilds = (
  root: string,
  builds: Builds,
  check: (pass: boolean, label: string, detail: string) => void,
) => {
  for (const app of names) {
    const recorded = builds[app]
    const current = recorded === fingerprint(root, app)

    const detail =
      recorded === undefined
        ? "launch did not make this build; start a fresh run without --no-build"
        : "built from sources that differ from the checkout"

    check(current, apps[app].label, current ? "" : detail)
  }
}
