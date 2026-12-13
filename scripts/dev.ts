import { type ChildProcess, type SpawnOptions, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import desktop from "../apps/desktop/package.json" with { type: "json" }
import {
  DEMO_SCENARIOS,
  gateDemoWindow,
  prepareFakeHome,
  waitForNextDemo,
  workspaceScenario,
} from "../apps/server/test/demoHome.ts"

const root = join(import.meta.dirname, "..")

const desktopDir = join(root, "apps", "desktop")

const serverDir = join(root, "apps", "server")

const isWindows = process.platform === "win32"

const { values } = parseArgs({
  options: { fake: { type: "boolean" }, scenario: { type: "string" } },
})

if (values.scenario !== undefined && (!values.fake || !DEMO_SCENARIOS.includes(values.scenario)))
  throw new Error("Use dev:fake --scenario everyday, empty or permission")

const workspace = workspaceScenario(values.scenario)

if (workspace && process.env["GLASS_FAKE_SCALE"] !== undefined)
  throw new Error("Only the everyday demo supports GLASS_FAKE_SCALE")

const fake = values.fake && !workspace

const serverDist = join(serverDir, fake ? "dist-fake-dev" : "dist-dev")

const serverEntries = [
  ...(fake ? ["fakeBackend.mjs", "fakeSandboxProvider.mjs"] : ["bin.mjs"]),
  "sqlReadWorker.mjs",
  "agentHost.mjs",
]

const serverInstalled = serverEntries.map((name) => join(serverDist, name))

const desktopBuild = join(desktopDir, "dist-dev")

const desktopOutputs = ["main", "preload", "browserPreload"].map((name) =>
  join(desktopBuild, name, "index.cjs"),
)

const installed = [...desktopOutputs, ...serverInstalled]

const serverSources = [
  join(root, "pnpm-lock.yaml"),
  join(serverDir, "vite.config.ts"),
  join(serverDir, "src"),
  ...(fake ? [join(serverDir, "test")] : []),
  join(root, "packages", "contracts", "src"),
  join(root, "packages", "plugin", "src"),
]

const exist = (files: ReadonlyArray<string>) => files.every((file) => existsSync(file))

const lastChanged = (path: string): number => {
  const stats = statSync(path)

  if (!stats.isDirectory()) return stats.mtimeMs

  return Math.max(0, ...readdirSync(path).map((name) => lastChanged(join(path, name))))
}

const complete = join(serverDist, "installed")

const serverUpToDate =
  existsSync(complete) &&
  exist(serverInstalled) &&
  Math.max(...serverSources.map(lastChanged)) < Math.min(...serverInstalled.map(lastChanged))

// WARNING: Never rebuild reused server bundles in place. A backend that reads a half-written agentHost.mjs takes it for another build and shuts down the running agent host.
const serverBuild = `${serverDist}-watch`

const serverOutputs = serverEntries.map((name) => join(serverBuild, name))

const built = [...desktopOutputs, ...serverOutputs]

const fingerprint = (files: ReadonlyArray<string>) => {
  const hash = createHash("sha256")

  for (const file of files) hash.update(readFileSync(file))

  return hash.digest("hex")
}

const empty = (dir: string) => {
  mkdirSync(dir, { recursive: true })

  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true })
}

// WARNING: Either pack job can start another build while we read the files. Only install bytes covered by the same two completion markers throughout.
const readServer = () => {
  const names = readdirSync(serverBuild)
  const ready = names.filter((name) => name.endsWith(".ready"))

  if (
    !ready.some((name) => name.startsWith("backend-")) ||
    !ready.some((name) => name.startsWith("host-")) ||
    !exist(serverOutputs)
  )
    return undefined

  const version = exist(desktopOutputs) ? fingerprint(built) : undefined

  const files = names
    .filter((name) => !name.endsWith(".ready"))
    .map((name) => ({ name, bytes: readFileSync(join(serverBuild, name)) }))

  if (!ready.every((name) => existsSync(join(serverBuild, name)))) return undefined

  const install = () => {
    empty(serverDist)

    for (const { name, bytes } of files) writeFileSync(join(serverDist, name), bytes)
    writeFileSync(complete, "")
  }

  return { version, install }
}

const children = new Set<ChildProcess>()

const start = (
  command: string,
  args: Array<string>,
  options: Pick<SpawnOptions, "cwd" | "env" | "stdio" | "timeout"> = {},
) => {
  const child = spawn(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
    detached: !isWindows,
  })

  children.add(child)
  child.once("close", () => children.delete(child))

  return child
}

const stopTree = (child: ChildProcess) => {
  if (child.exitCode !== null || child.pid === undefined) return

  if (isWindows) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" })
  } else {
    process.kill(-child.pid, "SIGTERM")
  }
}

let shuttingDown = false

let fakeHome: string | undefined

const stopping = new AbortController()

let servicesStopped: Promise<void> | undefined

let restartTimer: NodeJS.Timeout | undefined

const shutdown = async (code: number) => {
  if (shuttingDown) return
  shuttingDown = true
  stopping.abort()
  clearTimeout(restartTimer)

  await Promise.all(
    Array.from(
      children,
      (child) =>
        new Promise<void>((resolve) => {
          child.once("close", () => resolve())
          stopTree(child)
        }),
    ),
  )

  await servicesStopped

  if (fakeHome) {
    const { removeGlassHome } = await import("../apps/server/test/glassHome.ts")
    await removeGlassHome(fakeHome)
  }

  process.exit(code)
}

process.on("SIGINT", () => void shutdown(0))

process.on("SIGTERM", () => void shutdown(0))

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const portIsOpen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1")
    socket.once("connect", () => {
      socket.end()
      resolve(true)
    })
    socket.once("error", () => resolve(false))
  })

const waitFor = async (what: string, ready: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 600; attempt++) {
    if (await ready()) return
    await sleep(100)
  }

  console.error(`[dev] Timed out waiting for ${what}`)
  await shutdown(1)
}

const pickRendererPort = async () => {
  let hash = 0

  for (const char of root) hash = (hash * 31 + char.charCodeAt(0)) >>> 0

  for (let port = 5733 + (hash % 1000); ; port++) {
    if (!(await portIsOpen(port))) return port
  }
}

const RENDERER_PORT = await pickRendererPort()

const devServerUrl = `http://127.0.0.1:${RENDERER_PORT}`

const builtDirs = new Set(built.map((file) => join(file, "..")))

for (const dir of builtDirs) empty(dir)

const vp = (dir: string, args: Array<string>, env?: NodeJS.ProcessEnv) =>
  start(
    process.execPath,
    [join(dir, "node_modules", "vite-plus", "bin", "vp"), ...args, "--logLevel", "warn"],
    { cwd: dir, env },
  )

vp(desktopDir, ["dev", "--port", String(RENDERER_PORT)])

vp(serverDir, ["pack", "--watch", "--out-dir", serverBuild, "--no-clean"], {
  ...process.env,
  GLASS_PACK_BACKEND: fake ? "fake" : "real",
  GLASS_DEV_SERVER_BUILD: serverBuild,
})

vp(desktopDir, ["pack", "--watch"], { ...process.env, GLASS_DESKTOP_OUT_DIR: desktopBuild })

let launchEnv: NodeJS.ProcessEnv = process.env

let seedWindow: ((child: ChildProcess) => void) | undefined

if (workspace) {
  const { startDemoWorkspace, seedPermission } =
    await import("../apps/server/test/demoWorkspace.ts")

  fakeHome = mkdtempSync(join(tmpdir(), `glass-dev-${workspace}-`))

  try {
    const services = await startDemoWorkspace(fakeHome, workspace, "inherit", stopping.signal)

    if (workspace === "permission") seedWindow = (child) => seedPermission(child, services.child)

    launchEnv = services.env
    servicesStopped = new Promise<void>((resolve) => {
      services.child.once("exit", () => {
        resolve()

        if (!shuttingDown) void shutdown(1)
      })
    })
    console.log(
      `[dev] ${workspace} workspace with local services at ${Math.round(performance.now())} ms`,
    )
  } catch (error) {
    console.error(error)
    await shutdown(1)
  }
}

const electronPath: string = createRequire(join(desktopDir, "package.json"))("electron")

const electronEnv: NodeJS.ProcessEnv = { ...launchEnv, VITE_DEV_SERVER_URL: devServerUrl }

delete electronEnv["ELECTRON_RUN_AS_NODE"]

const prepareServer = async () => {
  if (!serverUpToDate) {
    await waitFor("the first server build", () => {
      const server = readServer()

      if (!server) return false
      server.install()

      return true
    })
  }

  if (!fake || shuttingDown) return

  fakeHome = mkdtempSync(join(tmpdir(), "glass-dev-fake-"))
  electronEnv["GLASS_FAKE_BACKEND"] = "1"
  electronEnv["GLASS_HOME"] = fakeHome
  console.log(`[dev] Local GitHub and scripted model responses. Demo data in ${fakeHome}`)
  await prepareFakeHome(electronEnv, { backend: join(serverDist, "fakeBackend.mjs"), start })
}

const prepareDesktop = async () => {
  await Promise.all([
    waitFor("the Vite dev server", () => portIsOpen(RENDERER_PORT)),
    waitFor("the first desktop build", () => exist(desktopOutputs)),
  ])

  if (fake) console.log(`[dev] Vite and desktop available at ${Math.round(performance.now())} ms`)
}

try {
  await Promise.all([prepareDesktop(), prepareServer()])
} catch (error) {
  if (!shuttingDown) {
    console.error(error)
    await shutdown(1)
  }
}

// WARNING: Electron derives the app name, and from it the user data directory, from this package.json's productName or name.
writeFileSync(
  join(desktopBuild, "package.json"),
  JSON.stringify({ ...desktop, main: "main/index.cjs" }),
)

const electronArgs = [desktopBuild]

if (fakeHome) electronArgs.push(`--user-data-dir=${join(fakeHome, "user-data")}`)

let electron: ChildProcess | undefined

let launched: string | undefined

let seeding = false

let announced: string | undefined

const announceReady = () => {
  if (announced === launched) return
  announced = launched
  console.log(
    fake || workspace === "permission"
      ? `[dev] Ready: Electron is running the latest build with the demo seeded at ${Math.round(performance.now())} ms`
      : "[dev] Ready: Electron is running the latest build",
  )
}

const launchElectron = () => {
  if (shuttingDown) return

  const firstLaunch = launched === undefined
  launched = fingerprint(installed)
  announced = undefined

  const seed = firstLaunch ? seedWindow : undefined

  if ((fake || seed) && fakeHome) {
    seeding = true
    waitForNextDemo(fakeHome, firstLaunch).then(
      () => {
        seeding = false
        scheduleRestart()
      },
      (error: Error) => {
        console.error(`[dev] ${error.message}`)
        void shutdown(1)
      },
    )
  }

  const env = { ...electronEnv }

  if (firstLaunch && (fake || seed)) gateDemoWindow(env)

  const child = start(electronPath, electronArgs, {
    env,
    stdio: seed ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
  })

  seed?.(child)
  electron = child
  child.once("exit", (code) => {
    if (electron !== child || shuttingDown) return
    console.log(`[dev] Electron exited with code ${code}; stopping`)
    void shutdown(code ?? 0)
  })
}

const scheduleRestart = () => {
  // WARNING: Interrupting initial setup consumes demo-prepared and leaves a partial home on restart.
  if (seeding || shuttingDown) return
  clearTimeout(restartTimer)
  restartTimer = setTimeout(() => {
    const server = readServer()

    if (!server?.version) return

    if (server.version === launched) return announceReady()

    console.log("[dev] Rebuilt; restarting Electron")
    const previous = electron
    electron = undefined

    if (previous) stopTree(previous)

    server.install()

    launchElectron()

    if (!seeding) announceReady()
  }, 300)
}

for (const dir of builtDirs) {
  watch(dir, (_event, filename) => {
    if (
      filename === null ||
      filename.endsWith(".ready") ||
      desktopOutputs.includes(join(dir, filename))
    )
      scheduleRestart()
  })
}

launchElectron()

scheduleRestart()
