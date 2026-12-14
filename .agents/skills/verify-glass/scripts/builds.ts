import { mkdirSync, readdirSync, realpathSync, statSync, symlinkSync } from "node:fs"
import { copyFile, utimes } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { isDeepStrictEqual } from "node:util"

const demoDir = "apps/server/dist-demo"
const serverFiles = ["bin.mjs", "agentHost.mjs", "sqlReadWorker.mjs"].map((file) => join("apps/server/dist", file))
const desktopFiles = ["renderer/index.html", "main/index.cjs", "preload/index.cjs", "browserPreload/index.cjs"]
  .map((file) => join("apps/desktop/dist", file))
const demoFiles = ["serveDemoWorkspace.mjs", "fakeSandboxProvider.mjs"].map((file) => join(demoDir, file))

const filesUnder = (root: string, folder: string) =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))

const inventory = (root: string, folders: string[], extras: string[]) =>
  [...folders.flatMap((dir) => filesUnder(root, dir)), ...extras].sort().map((file) => {
    const { size, mtimeMs, ctimeMs } = statSync(join(root, file))
    return { file, size, mtimeMs, ctimeMs }
  })

const pin = async (root: string, state: string, folders: string[], extras: string[], required: string[]) => {
  const files = inventory(root, folders, extras)
  for (const file of required) {
    if (!files.some((entry) => entry.file === file)) throw new Error(`Missing ${file}. Run pnpm build.`)
  }
  for (const dir of new Set(files.map(({ file }) => dirname(file)))) {
    mkdirSync(join(state, dir), { recursive: true })
  }

  // WARNING: Cleanup must wait for every writer, even if a concurrent rebuild removes a file.
  const results = await Promise.allSettled(files.map(async ({ file, mtimeMs }) => {
    const target = join(state, file)
    await copyFile(join(root, file), target)
    if (required.includes(file) || file.endsWith(".mjs")) await utimes(target, new Date(), mtimeMs / 1000)
  }))
  for (const result of results) if (result.status === "rejected") throw result.reason
  if (!isDeepStrictEqual(files, inventory(root, folders, extras))) {
    throw new Error("Build changed during launch. Retry after it finishes.")
  }
}

export const pinDesktop = (root: string, state: string) =>
  pin(root, state, ["apps/desktop/dist", "apps/desktop/build"], ["apps/desktop/package.json"], desktopFiles)

export const pinServer = async (root: string, state: string, demo: boolean) => {
  const server = "apps/server/dist"
  if (!demo) return pin(root, state, [server], [], serverFiles)

  // WARNING: pnpm's package links are relative to the original node_modules directory.
  for (const name of ["@octokit/graphql-schema", "@anthropic-ai/claude-agent-sdk", "@earendil-works/pi-coding-agent"]) {
    const path = join("apps/server/node_modules", name)
    mkdirSync(dirname(join(state, path)), { recursive: true })
    symlinkSync(realpathSync(join(root, path)), join(state, path), "junction")
  }

  const images = ["demoHeadingBefore.png", "demoHeadingAfter.png", "demoSketch.png"]
    .map((file) => join("apps/server/test", file))
  await pin(root, state, [server, demoDir], images, [...serverFiles, ...demoFiles])
}

export const demoBuild = (root: string) => ({
  startedAt: Date.now(),
  modules: readdirSync(join(root, demoDir)).filter((name) => name.endsWith(".mjs")),
})

export const checkBuilds = (
  root: string,
  state: string,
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
      const time = statSync(join(state, file), { throwIfNoEntry: false })?.mtimeMs ?? 0

      if (time < sources) return check(false, name, `${file} missing or older than sources`)
      if (time > started) return check(false, name, `${file} rebuilt after launch`)
    }
    check(true, name, "")
  }

  const shared = Math.max(modified("pnpm-lock.yaml"), newest("packages/contracts/src"), newest("packages/plugin/src"))
  const server = Math.max(shared, newest("apps/server/src"), modified("apps/server/vite.config.ts"))
  const desktop = Math.max(shared, newest("apps/desktop/src"), modified("apps/desktop/vite.config.ts"), modified("apps/desktop/index.html"))

  build("Server build", server, launchedAt, serverFiles)
  build("Desktop build", desktop, launchedAt, desktopFiles)

  if (demo) {
    const files = new Set(["serveDemoWorkspace.mjs", "fakeSandboxProvider.mjs", ...demo.modules])

    build("Demo build", Math.max(server, newest("apps/server/test")), demo.startedAt,
      [...files].map((name) => join(demoDir, name)))
  }
}
