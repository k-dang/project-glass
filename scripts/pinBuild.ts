import { copyFileSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { demoImages } from "../apps/server/test/demoImages.ts"
import { serverTestDir, sessionRecordings } from "../apps/server/test/galleryReplay.ts"

export const demoDir = "apps/server/dist-demo"

const serverFiles = ["bin.mjs", "agentHost.mjs", "sqlReadWorker.mjs"].map((file) =>
  join("apps/server/dist", file),
)

const desktopFiles = [
  "renderer/index.html",
  "main/index.cjs",
  "preload/index.cjs",
  "browserPreload/index.cjs",
].map((file) => join("apps/desktop/dist", file))

const demoFiles = ["serveDemoWorkspace.mjs", "fakeSandboxProvider.mjs"].map((file) =>
  join(demoDir, file),
)

const filesUnder = (root: string, folder: string) =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))

const inventory = (root: string, folders: string[], extras: string[]) =>
  [...folders.flatMap((dir) => filesUnder(root, dir)), ...extras].toSorted().map((file) => {
    const { size, mtimeMs, ctimeMs } = statSync(join(root, file))

    return { file, size, mtimeMs, ctimeMs }
  })

const pin = (
  root: string,
  state: string,
  folders: string[],
  extras: string[],
  required: string[],
) => {
  const files = inventory(root, folders, extras)

  for (const file of required) {
    if (!files.some((entry) => entry.file === file))
      throw new Error(`Missing ${file}. Run pnpm build.`)
  }

  for (const dir of new Set(files.map(({ file }) => dirname(file)))) {
    mkdirSync(join(state, dir), { recursive: true })
  }

  for (const { file } of files) copyFileSync(join(root, file), join(state, file))

  if (!isDeepStrictEqual(files, inventory(root, folders, extras))) {
    throw new Error("Build changed during launch. Retry after it finishes.")
  }
}

export const pinDesktop = (root: string, state: string) =>
  pin(
    root,
    state,
    ["apps/desktop/dist", "apps/desktop/build"],
    ["apps/desktop/package.json"],
    desktopFiles,
  )

export const pinServer = (root: string, state: string, mode: "ordinary" | "demo" | "gallery") => {
  const server = "apps/server/dist"

  if (mode === "ordinary") return pin(root, state, [server], [], serverFiles)

  for (const name of [
    "@octokit/graphql-schema",
    "@anthropic-ai/claude-agent-sdk",
    "@earendil-works/pi-coding-agent",
  ]) {
    const path = join("apps/server/node_modules", name)
    mkdirSync(dirname(join(state, path)), { recursive: true })
    const packageDirectory = realpathSync(join(root, path))
    symlinkSync(packageDirectory, join(state, path), "junction")
  }

  const images = Object.values(demoImages).map((file) => join(serverTestDir, file))

  const folders = [server, demoDir]

  if (mode === "gallery") folders.push(sessionRecordings(serverTestDir))
  pin(root, state, folders, images, [...serverFiles, ...demoFiles])
}

export const workspaceBuild = (state: string) => ({
  demo: join(state, demoDir),
  server: join(state, "apps/server/dist"),
})
