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
  configureDemoWindow,
  demoVisible,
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

const workspace = values.fake ? workspaceScenario(values.scenario) : undefined

if (workspace && workspace !== "everyday" && process.env["GLASS_FAKE_SCALE"] !== undefined)
  throw new Error("Only the everyday demo supports GLASS_FAKE_SCALE")

const fake = workspace !== undefined

const seeded = fake && workspace !== "empty"

const serverDist = join(serverDir, "dist-dev")

const serverEntries = [
  "bin.mjs",
  ...(fake ? ["fakeSandboxProvider.mjs", "serveDemoWorkspace.mjs"] : []),
  "sqlReadWorker.mjs",
  "agentHost.mjs",
]

const desktopBuild = join(desktopDir, "dist-dev")

const desktopOutputs = ["main", "preload", "browserPreload"].map((name) =>
  join(desktopBuild, name, "index.cjs"),
)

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

const installedNames = () => readFileSync(complete, "utf8").split("\n")

const currentServer = () => {
  if (!existsSync(complete)) return false
  const names = installedNames()

  return (
    names.includes("serveDemoWorkspace.mjs") === fake &&
    serverEntries.every((entry) => names.includes(entry)) &&
    exist(names.map((name) => join(serverDist, name))) &&
    Math.max(...serverSources.map(lastChanged)) < statSync(complete).mtimeMs
  )
}

// WARNING: Never rebuild reused server bundles in place. A backend that reads a half-written agentHost.mjs takes it for another build and shuts down the running agent host.
const serverBuild = `${serverDist}-watch`

const readFiles = (dir: string, names: string[]) =>
  names.map((name) => ({ name, bytes: readFileSync(join(dir, name)) }))

const fingerprint = (files: ReturnType<typeof readFiles>) => {
  const hash = createHash("sha256")

  for (const file of desktopOutputs) hash.update(readFileSync(file))

  for (const { name, bytes } of files) {
    if (name.endsWith(".mjs")) hash.update(name).update(bytes)
  }

  return hash.digest("hex")
}

const installedVersion = () =>
  fingerprint(
    readFiles(
      serverDist,
      installedNames().filter((name) => name.endsWith(".mjs")),
    ),
  )

const empty = (dir: string) => {
  mkdirSync(dir, { recursive: true })

  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true })
}

// WARNING: A pack job can start another build while we read the files. Only install bytes covered by the same completion markers throughout.
const readServer = () => {
  const ready = readdirSync(serverBuild).filter((name) => name.endsWith(".ready"))

  const jobs = fake ? ["backend", "host", "demo"] : ["backend", "host"]

  if (!jobs.every((job) => ready.some((name) => name.startsWith(`${job}-`)))) return undefined

  const markers = ready.map((name) => join(serverBuild, name))

  let names: string[]

  try {
    names = markers.flatMap((marker) => readFileSync(marker, "utf8").split("\n")).toSorted()
  } catch (error) {
    if (!exist(markers)) return undefined
    throw error
  }

  if (!serverEntries.every((entry) => names.includes(entry))) return undefined

  const files = readFiles(serverBuild, names)

  if (!exist(markers)) return undefined

  const install = () => {
    empty(serverDist)

    for (const { name, bytes } of files) writeFileSync(join(serverDist, name), bytes)
    writeFileSync(complete, names.join("\n"))
  }

  const version = exist(desktopOutputs) ? fingerprint(files) : undefined

  return { version, install }
}

const children = new Set<ChildProcess>()

const start = (
  command: string,
  args: Array<string>,
  options: Pick<SpawnOptions, "cwd" | "env" | "stdio"> = {},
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

let servicesChild: ChildProcess | undefined

const removals = new Set<Promise<void>>()

const retireWorkspace = async () => {
  await servicesStopped

  const home = fakeHome

  if (!home) return

  fakeHome = undefined

  // WARNING: On Windows the old CLI can keep its checkout locked for seconds after shutdown.
  const removal = import("../apps/server/test/glassHome.ts")
    .then(({ removeGlassHome }) => removeGlassHome(home))
    .catch((error: Error) => {
      console.error(`[dev] Could not remove ${home}`, error)
      process.exitCode = 1
    })

  removals.add(removal)
  void removal.then(() => removals.delete(removal))
}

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

  await retireWorkspace()
  await Promise.all(removals)
  process.exit(code || process.exitCode || 0)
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

const builtDirs = [serverBuild, ...desktopOutputs.map((file) => join(file, ".."))]

for (const dir of builtDirs) empty(dir)

const vp = (dir: string, args: Array<string>, env?: NodeJS.ProcessEnv) =>
  start(
    process.execPath,
    [join(dir, "node_modules", "vite-plus", "bin", "vp"), ...args, "--logLevel", "warn"],
    {
      cwd: dir,
      env,
      // WARNING: Sharing piped stdin can stall a pack watcher started after Electron on Windows.
      stdio:
        args[0] === "pack" && !process.stdin.isTTY ? ["ignore", "inherit", "inherit"] : "inherit",
    },
  )

vp(desktopDir, ["dev", "--port", String(RENDERER_PORT)])

const serverUpToDate = currentServer()

let deferServerWatch = seeded && serverUpToDate

const watchServer = () =>
  vp(serverDir, ["pack", "--watch", "--out-dir", serverBuild, "--no-clean"], {
    ...process.env,
    GLASS_DEV_DEMO: fake ? "1" : "0",
    GLASS_DEV_SERVER_BUILD: serverBuild,
  })

if (!deferServerWatch) watchServer()

vp(desktopDir, ["pack", "--watch"], { ...process.env, GLASS_DESKTOP_OUT_DIR: desktopBuild })

let launchEnv: NodeJS.ProcessEnv = process.env

let seedWindow: ((child: ChildProcess) => void) | undefined

const electronPath: string = createRequire(join(desktopDir, "package.json"))("electron")

const prepareServer = async () => {
  if (!serverUpToDate) {
    await waitFor("the first server build", () => {
      const server = readServer()

      if (!server) return false
      server.install()

      return true
    })
  }

  await prepareWorkspace()
}

const prepareWorkspace = async () => {
  if (!workspace || shuttingDown) return
  const { startDemoWorkspace, seedWorkspace } = await import("../apps/server/test/demoWorkspace.ts")

  if (shuttingDown) return
  fakeHome = mkdtempSync(join(tmpdir(), `glass-dev-${workspace}-`))
  console.log(`[dev] Local GitHub and scripted model responses. Demo data in ${fakeHome}`)

  console.log("[dev] Press Ctrl+Shift+D in Glass for demo controls (Cmd+Shift+D on Mac)")

  const starting = startDemoWorkspace(fakeHome, workspace, {
    signal: stopping.signal,
    build: serverDist,
    scale: process.env["GLASS_FAKE_SCALE"],
  })

  servicesStopped = starting.then(
    ({ closed }) => closed,
    () => undefined,
  )

  const services = await starting

  servicesChild = services.child

  if (seeded) seedWindow = (child) => seedWorkspace(child, services.child)
  launchEnv = services.env
  void services.closed.then(() => {
    if (servicesChild === services.child && !shuttingDown) void shutdown(1)
  })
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

let electron: ChildProcess | undefined

let launched: string | undefined

let seeding = false

let announced: string | undefined

const announceReady = () => {
  if (announced === launched) return
  announced = launched
  console.log(
    seeded
      ? `[dev] Ready: Electron is running the latest build with the demo seeded at ${Math.round(performance.now())} ms`
      : "[dev] Ready: Electron is running the latest build",
  )
}

const launchElectron = () => {
  if (shuttingDown) return

  const firstLaunch = launched === undefined
  launched = installedVersion()
  announced = undefined

  const seed = firstLaunch ? seedWindow : undefined

  if (seed && fakeHome) {
    seeding = true
    demoVisible(fakeHome).then(
      () => {
        seeding = false

        if (shuttingDown) return

        // WARNING: Even a warm pack watcher rebuilds every server entry on startup. Give the live CLIs the CPU first.
        if (deferServerWatch) {
          deferServerWatch = false
          watchServer()

          if (currentServer() && exist(desktopOutputs) && launched === installedVersion())
            announceReady()
        }

        scheduleRestart()
      },
      (error: Error) => {
        console.error(`[dev] ${error.message}`)
        void shutdown(1)
      },
    )
  }

  const env: NodeJS.ProcessEnv = { ...launchEnv, VITE_DEV_SERVER_URL: devServerUrl }
  delete env["ELECTRON_RUN_AS_NODE"]

  if (workspace) configureDemoWindow(env, seed ? workspace : undefined, true)

  const electronArgs = [desktopBuild]

  if (fakeHome) electronArgs.push(`--user-data-dir=${join(fakeHome, "user-data")}`)

  const child = start(electronPath, electronArgs, {
    env,
    stdio: workspace ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
  })

  seed?.(child)
  electron = child

  if (workspace)
    child.on("message", (message) => {
      if (message !== "reset" || electron !== child) return
      clearTimeout(restartTimer)
      electron = undefined
      child.once("exit", () => {
        if (!shuttingDown) void resetDemo()
      })
    })

  child.once("exit", (code) => {
    if (electron !== child || shuttingDown) return
    console.log(`[dev] Electron exited with code ${code}; stopping`)
    void shutdown(code ?? 0)
  })
}

const resetDemo = async () => {
  if (!fakeHome || !servicesChild) return
  console.log("[dev] Resetting demo")

  try {
    const previous = servicesChild
    servicesChild = undefined
    previous.kill()
    await retireWorkspace()

    if (shuttingDown) return
    launched = undefined
    await prepareWorkspace()
    launchElectron()
    scheduleRestart()
  } catch (error) {
    if (!shuttingDown) {
      console.error(error)
      await shutdown(1)
    }
  }
}

const scheduleRestart = () => {
  // WARNING: Restarting during setup would leave a partially seeded home.
  if (seeding || shuttingDown || !electron) return
  clearTimeout(restartTimer)
  restartTimer = setTimeout(() => {
    const server = readServer()

    if (!server?.version) return

    if (server.version === launched) return announceReady()

    console.log("[dev] Rebuilt; restarting Electron")
    const previous = electron

    if (!previous) return
    electron = undefined
    previous.once("exit", () => {
      if (shuttingDown) return
      server.install()
      launchElectron()
      scheduleRestart()
    })

    // WARNING: taskkill /T also stops the agent host and cuts off every live Turn on Windows.
    previous.kill()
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
