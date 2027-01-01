import {
  type ChildProcess,
  type Serializable,
  type SpawnOptions,
  spawn,
  spawnSync,
} from "node:child_process"
import { mkdtempSync, watch, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import desktop from "../apps/desktop/package.json" with { type: "json" }
import {
  DEMO_SCENARIOS,
  configureDemoWindow,
  demoWindowPreload,
  demoSeeded,
  forgetDemoFailure,
  sendEndpoint,
  workspaceScenario,
} from "../apps/server/test/demoHome.ts"

import { freePort } from "../apps/server/test/ports.ts"
import { devBuild } from "./devBuild.ts"
import { electronArgs } from "./electronLaunch.ts"

const root = join(import.meta.dirname, "..")

const desktopDir = join(root, "apps", "desktop")

const serverDir = join(root, "apps", "server")

const isWindows = process.platform === "win32"

const { values } = parseArgs({
  options: {
    fake: { type: "boolean" },
    scenario: { type: "string" },
    background: { type: "boolean" },
    fresh: { type: "boolean", default: false },
  },
})

if (values.scenario !== undefined && (!values.fake || !DEMO_SCENARIOS.includes(values.scenario)))
  throw new Error("Use dev:fake --scenario everyday, empty or permission")

const workspace = values.fake ? workspaceScenario(values.scenario ?? "empty") : undefined

if (workspace && workspace !== "everyday" && process.env["GLASS_FAKE_SCALE"] !== undefined)
  throw new Error("Only the everyday demo supports GLASS_FAKE_SCALE")

if (values.fresh && workspace !== "everyday")
  throw new Error("Only the everyday demo supports --fresh")

const fake = workspace !== undefined

const desktopJobs = ["main", "preload", "browserPreload"]

const shell = devBuild(
  desktopDir,
  desktopJobs,
  desktopJobs.map((name) => "src/" + name),
)

const server = devBuild(
  serverDir,
  fake ? ["backend", "host", "demo"] : ["backend", "host"],
  fake ? ["src", "test"] : ["src"],
)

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
  liveSetup?.abort()
  liveSetup = undefined
  await servicesStopped

  const home = fakeHome

  if (!home) return

  fakeHome = undefined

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

const launchedOverIpc = process.send && fake

if (launchedOverIpc) process.once("disconnect", () => void shutdown(0))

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

const DEBUGGING_PORT = await freePort()

const devServerUrl = `http://127.0.0.1:${RENDERER_PORT}`

const vp = (dir: string, args: Array<string>, options: Pick<SpawnOptions, "env" | "stdio"> = {}) =>
  start(
    process.execPath,
    [join(dir, "node_modules", "vite-plus", "bin", "vp"), ...args, "--logLevel", "warn"],
    { cwd: dir, ...options },
  )

const watchPack = (dir: string, args: Array<string>, env: NodeJS.ProcessEnv) =>
  vp(dir, ["pack", "--watch", ...args], {
    env,
    // WARNING: Sharing stdin can stall a pack watcher started after Electron on Windows.
    stdio: ["ignore", "inherit", "inherit"],
  })

const afterFirstPaint: Array<() => void> = []

const prepareBuild = async (
  build: ReturnType<typeof devBuild>,
  name: string,
  startWatch: () => void,
) => {
  const current = build.prepare()

  if (fake && current) afterFirstPaint.push(startWatch)
  else startWatch()

  if (current) return
  await waitFor("the first " + name + " build", () => {
    const result = build.read()

    if (!result) return false
    result.install()

    return true
  })
}

let launchEnv: NodeJS.ProcessEnv = process.env

let liveStarted = false

let liveSetup: AbortController | undefined

const electronPath: string = createRequire(join(desktopDir, "package.json"))("electron")

const prepareServer = async () => {
  await prepareBuild(server, "server", () =>
    watchPack(serverDir, ["--out-dir", server.staging, "--no-clean"], {
      ...process.env,
      GLASS_DEV_DEMO: fake ? "1" : "0",
      GLASS_DEV_SERVER_BUILD: server.staging,
    }),
  )
  await prepareWorkspace()
}

const prepareWorkspace = async () => {
  if (!workspace || shuttingDown) return
  const { startDemoWorkspace } = await import("../apps/server/test/demoWorkspace.ts")

  if (shuttingDown) return
  fakeHome = mkdtempSync(join(tmpdir(), `glass-dev-${workspace}-`))
  console.log(`[dev] Local GitHub and scripted model responses. Demo data in ${fakeHome}`)

  const starting = startDemoWorkspace(fakeHome, workspace, {
    signal: stopping.signal,
    build: { demo: server.dist, server: server.dist },
    scale: process.env["GLASS_FAKE_SCALE"],
    fresh: values.fresh,
  })

  servicesStopped = starting.then(
    ({ closed }) => closed,
    () => undefined,
  )

  const services = await starting

  servicesChild = services.child
  liveStarted = false
  launchEnv = services.env
  void services.closed.then(() => {
    if (servicesChild === services.child && !shuttingDown) void shutdown(1)
  })
}

const prepareDesktop = async () => {
  await Promise.all([
    waitFor("the Vite dev server", () => portIsOpen(RENDERER_PORT)),
    prepareBuild(shell, "desktop", () =>
      watchPack(desktopDir, [], { ...process.env, GLASS_DESKTOP_OUT_DIR: shell.staging }),
    ),
  ])

  if (fake) console.log(`[dev] Vite and desktop available at ${Math.round(performance.now())} ms`)
}

try {
  vp(desktopDir, ["dev", "--port", String(RENDERER_PORT)])
  await Promise.all([prepareDesktop(), prepareServer()])
} catch (error) {
  if (!shuttingDown) {
    console.error(error)
    await shutdown(1)
  }
}

let electron: ChildProcess | undefined

let firstLaunch = true

let showing = false

let announced = false

const announceReady = () => {
  if (announced) return
  announced = true
  console.log(
    fake
      ? `[dev] Ready: Electron is running the latest build with the demo window open at ${Math.round(performance.now())} ms`
      : "[dev] Ready: Electron is running the latest build",
  )
}

const launchElectron = () => {
  if (shuttingDown) return

  const first = firstLaunch
  firstLaunch = false
  announced = false
  writeFileSync(
    join(shell.dist, "package.json"),
    JSON.stringify({ ...desktop, main: "main/index.cjs" }),
  )

  const env: NodeJS.ProcessEnv = { ...launchEnv, VITE_DEV_SERVER_URL: devServerUrl }
  delete env["ELECTRON_RUN_AS_NODE"]

  if (fakeHome) {
    const visible = configureDemoWindow(fakeHome, env, {
      scenario: first ? workspace : undefined,
      controls: workspace,
    })

    showing = true
    visible().then(
      () => {
        showing = false

        if (shuttingDown) return
        console.log(`[dev] Demo window visible at ${Math.round(performance.now())} ms`)

        if (afterFirstPaint.length) {
          for (const startWatch of afterFirstPaint.splice(0)) startWatch()

          if (server.fresh() && shell.fresh()) announceReady()
        }

        scheduleRestart()
      },
      (error: Error) => {
        console.error(`[dev] ${error.message}`)
        void shutdown(1)
      },
    )
  }

  const args = electronArgs(shell.dist, {
    background: values.background === true,
    userData: fakeHome && join(fakeHome, "user-data"),
    preloads: fakeHome ? [demoWindowPreload] : [],
  })

  args.unshift(`--remote-debugging-port=${DEBUGGING_PORT}`)

  if (fake) console.log(`[dev] Starting Electron at ${Math.round(performance.now())} ms`)

  const child = start(electronPath, args, {
    env,
    stdio: workspace ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
  })

  electron = child

  if (workspace)
    child.on("message", (message) => {
      if (electron !== child) return

      if (message !== "reset") return startLive(message)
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

const startLive = (endpoint: Serializable) => {
  const services = servicesChild
  const home = fakeHome

  if (!services || !home) return

  if (liveStarted)
    return console.log("[dev] Live Threads already started. Reset the demo to start again")
  liveStarted = true
  import("../apps/server/test/demoEndpoint.ts")
    .then(({ decodeEndpoint }) => sendEndpoint(services, decodeEndpoint(endpoint)))
    .catch(() => electron?.kill())

  if (workspace !== "everyday") return
  console.log("[dev] Starting live Threads")
  const setup = new AbortController()
  liveSetup = setup
  clearTimeout(restartTimer)
  demoSeeded(home, setup.signal).then(
    (report) => {
      liveSetup = undefined
      console.log(`[dev] ${report}`)
      scheduleRestart()
    },
    (error: Error) => {
      if (setup.signal.aborted) return
      liveSetup = undefined
      console.error(`[dev] ${error.message}`)
      forgetDemoFailure(home)
      scheduleRestart()
    },
  )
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
    firstLaunch = true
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

const restartableElectron = () => (showing || liveSetup || shuttingDown ? undefined : electron)

const scheduleRestart = () => {
  const previous = restartableElectron()

  if (!previous) return
  clearTimeout(restartTimer)
  restartTimer = setTimeout(() => {
    if (previous !== restartableElectron()) return

    const backend = server.read()
    const desktopBuild = shell.read()

    if (!backend || !desktopBuild) return

    if (!backend.changed && !desktopBuild.changed) {
      backend.install()
      desktopBuild.install()

      return announceReady()
    }

    console.log("[dev] Rebuilt; restarting Electron")
    electron = undefined
    previous.once("exit", () => {
      if (shuttingDown) return
      backend.install()
      desktopBuild.install()
      launchElectron()
      scheduleRestart()
    })

    previous.kill()
  }, 300)
}

if (launchedOverIpc)
  process.on("message", (message) => {
    if (message === "reset") electron?.send("reset")
  })

for (const dir of [server.staging, shell.staging]) {
  watch(dir, (_event, filename) => {
    if (filename === null || filename.endsWith(".ready")) scheduleRestart()
  })
}

launchElectron()

scheduleRestart()
