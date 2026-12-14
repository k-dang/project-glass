import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"

const empty = (dir: string) => {
  mkdirSync(dir, { recursive: true })

  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true })
}

const version = (files: { name: string; bytes: Buffer }[]) => {
  const hash = createHash("sha256")

  for (const { name, bytes } of files) {
    if (!name.endsWith(".map")) hash.update(name).update(bytes)
  }

  return hash.digest("hex")
}

const root = join(import.meta.dirname, "..")

type Job = { config: string; started: number; inputs: string[]; outputs: string[] }

export const configuration = (app: string) => {
  const hash = createHash("sha256").update(process.version)
  const add = (file: string) => hash.update(file).update(readFileSync(file))

  for (const file of [
    "package.json",
    "node_modules/.pnpm/lock.yaml",
    "tsconfig.base.json",
    "vite.config.ts",
    "scripts/reportBuild.ts",
    "scripts/devBuild.ts",
  ])
    add(join(root, file))

  for (const dir of [app, join(root, "packages/contracts"), join(root, "packages/plugin")]) {
    add(join(dir, "package.json"))

    for (const name of readdirSync(dir)) {
      if (/^tsconfig.*\.json$/.test(name)) add(join(dir, name))
    }
  }

  add(join(app, "vite.config.ts"))

  return hash.digest("hex")
}

export const inputs = (app: string, sources: string[], config: string) => {
  const hash = createHash("sha256").update(sources.join(","))

  for (const dir of [app, join(root, "packages/contracts"), join(root, "packages/plugin")]) {
    for (const source of dir === app ? sources : ["src"]) {
      const path = join(dir, source)

      const files = statSync(path).isFile()
        ? [path]
        : readdirSync(path, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile() && !/\.test\.tsx?$/.test(entry.name))
            .map((entry) => join(entry.parentPath, entry.name))

      for (const file of files) hash.update(file).update(readFileSync(file))
    }
  }

  return `${config}:${hash.digest("hex")}`
}

export const devBuildDist = (app: string) => join(app, "dist-dev")

export const devBuildManifest = (app: string) => join(devBuildDist(app), "installed")

export const devBuild = (app: string, jobs: string[], sources: string[]) => {
  const dist = devBuildDist(app)
  const staging = dist + "-watch"
  const complete = devBuildManifest(app)

  const matches = (stamp: string) => {
    const config = configuration(app)

    return stamp.startsWith(config + ":") && stamp === inputs(app, sources, config)
  }

  let installed: string | undefined
  let verified: string | undefined
  const fresh = () => verified !== undefined && matches(verified)

  const prepare = () => {
    empty(staging)

    if (!existsSync(complete)) return false

    const [saved, ...names] = readFileSync(complete, "utf8").split("\n")

    if (!names.length || !names.every((name) => existsSync(join(dist, name)))) return false

    if (!saved || !matches(saved)) return false

    verified = saved
    installed = version(
      names
        .filter((name) => !name.endsWith(".map"))
        .map((name) => ({ name, bytes: readFileSync(join(dist, name)) })),
    )

    return true
  }

  const read = () => {
    const ready = readdirSync(staging).filter((name) => name.endsWith(".ready"))

    if (!jobs.every((job) => ready.some((name) => name.startsWith(job + "-")))) return undefined
    const markers = ready.map((name) => join(staging, name))
    const valid = () => markers.every((marker) => existsSync(marker))

    try {
      const built: Job[] = markers.map((marker) => JSON.parse(readFileSync(marker, "utf8")))
      const outputs = built.flatMap((job) => job.outputs).toSorted()

      const files = outputs.map((name) => ({ name, bytes: readFileSync(join(staging, name)) }))

      // WARNING: A watcher can start another build while we read the previous one's files.
      if (!valid()) return undefined
      const next = version(files)
      const changed = installed !== next

      return {
        changed,
        install() {
          const config = configuration(app)
          const stamp = inputs(app, sources, config)
          const manifest = [stamp, ...outputs].join("\n")

          if (!changed && existsSync(complete) && readFileSync(complete, "utf8") === manifest)
            return

          if (changed) empty(dist)

          for (const { name, bytes } of files) {
            if (!changed && !name.endsWith(".map")) continue
            const target = join(dist, name)
            mkdirSync(dirname(target), { recursive: true })
            writeFileSync(target, bytes)
          }

          // WARNING: A source may change before its watcher invalidates the previous marker.
          if (
            valid() &&
            built.every((job) => job.config === config) &&
            built.every((job) =>
              job.inputs.every(
                (file) =>
                  (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < job.started,
              ),
            )
          ) {
            writeFileSync(complete, manifest)
            verified = stamp
          }

          installed = next
        },
      }
    } catch (error) {
      if (!valid()) return undefined
      throw error
    }
  }

  return { dist, staging, prepare, read, fresh }
}
