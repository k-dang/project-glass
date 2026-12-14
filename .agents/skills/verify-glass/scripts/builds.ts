import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const demoDir = "apps/server/dist-demo"

// WARNING: A rebuild can replace a hashed chunk without the running helper ever loading its replacement.
export const demoBuild = (root: string) => ({
  startedAt: Date.now(),
  modules: readdirSync(join(root, demoDir)).filter((name) => name.endsWith(".mjs")),
})

export const checkBuilds = (
  root: string,
  launchedAt: number,
  demo: ReturnType<typeof demoBuild> | undefined,
  check: (pass: boolean, label: string, detail: string) => void,
) => {
  const modified = (path: string) => statSync(join(root, path), { throwIfNoEntry: false })?.mtimeMs ?? 0

  const newest = (dir: string) => Math.max(
    ...readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !/\.test\.tsx?$/.test(entry.name))
      .map((entry) => statSync(join(entry.parentPath, entry.name)).mtimeMs),
  )

  const build = (name: string, sources: number, started: number, files: string[]) => {
    for (const file of files) {
      const time = modified(file)

      if (time < sources) return check(false, name, `${file} missing or older than sources`)
      if (time > started) return check(false, name, `${file} rebuilt after launch`)
    }
    check(true, name, "")
  }

  const shared = Math.max(modified("pnpm-lock.yaml"), newest("packages/contracts/src"), newest("packages/plugin/src"))
  const server = Math.max(shared, newest("apps/server/src"), modified("apps/server/vite.config.ts"))
  const desktop = Math.max(shared, newest("apps/desktop/src"), modified("apps/desktop/vite.config.ts"), modified("apps/desktop/index.html"))

  build("Server build", server, launchedAt, [
    "apps/server/dist/bin.mjs",
    "apps/server/dist/agentHost.mjs",
    "apps/server/dist/sqlReadWorker.mjs",
  ])
  build("Desktop build", desktop, launchedAt, [
    "apps/desktop/dist/renderer/index.html",
    "apps/desktop/dist/main/index.cjs",
    "apps/desktop/dist/preload/index.cjs",
    "apps/desktop/dist/browserPreload/index.cjs",
  ])

  if (demo) {
    const files = new Set(["serveDemoWorkspace.mjs", "fakeSandboxProvider.mjs", ...demo.modules])

    build("Demo build", Math.max(server, newest("apps/server/test")), demo.startedAt,
      [...files].map((name) => join(demoDir, name)))
  }
}
