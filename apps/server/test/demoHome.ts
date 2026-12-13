import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process"
import { once } from "node:events"
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

export const DEMO_READY = "demo-ready"

const DEMO_VISIBLE = "demo-visible"

export const DEMO_FAILED = "demo-failed"

export const DEMO_PREPARED = "demo-prepared"

export const PREPARE_LOG = "prepare.log"

const DEMO_MINUTES = 5

export const DEMO_SCENARIOS = ["everyday", "empty", "permission"]

export type WorkspaceScenario = "empty" | "permission"

export const workspaceScenario = (scenario: string | undefined): WorkspaceScenario | undefined =>
  scenario === "empty" || scenario === "permission" ? scenario : undefined

const dataOf = (home: string) => join(home, ".project-glass")

// WARNING: The desktop gives the fake backend 20 seconds to report ready, too little to seed the demo without a snapshot, so launchers seed it into the home first.
export const prepareFakeHome = async (
  env: NodeJS.ProcessEnv,
  options: {
    backend?: string
    start?: (command: string, args: string[], options: SpawnOptions) => ChildProcess
    logFile?: string
  } = {},
) => {
  const home = env["GLASS_HOME"]

  if (home === undefined) throw new Error("Preparing a fake Glass home needs GLASS_HOME")

  const data = dataOf(home)
  const marker = join(data, DEMO_PREPARED)
  const alreadyPrepared = existsSync(marker)
  const backend = options.backend ?? join(import.meta.dirname, "..", "dist-fake", "fakeBackend.mjs")
  const logFile = options.logFile ?? join(data, PREPARE_LOG)
  mkdirSync(data, { recursive: true })
  console.log(`Preparing the demo; its log is ${logFile}`)
  const log = openSync(logFile, "a")

  try {
    const started = performance.now()

    const child = (options.start ?? spawn)(process.execPath, [backend, "--prepare"], {
      env,
      stdio: ["ignore", log, log],
      timeout: DEMO_MINUTES * 60_000,
    })

    let interrupted = false

    const interrupt = () => {
      interrupted = true
      child.kill()
    }

    // WARNING: Dev owns its preparation child and stops the whole process tree on shutdown.
    if (!options.start) {
      process.on("SIGINT", interrupt)
      process.on("SIGTERM", interrupt)
    }

    const [status] = await once(child, "close").finally(() => {
      process.off("SIGINT", interrupt)
      process.off("SIGTERM", interrupt)
    })

    if (interrupted) throw new Error("Demo preparation interrupted")

    if (status !== 0)
      throw new Error(
        `Preparing the demo failed or took over ${DEMO_MINUTES} minutes; see ${logFile}`,
      )

    const summary =
      alreadyPrepared || !existsSync(marker) ? "existing home" : readFileSync(marker, "utf8")

    console.log(`Demo prepared in ${Math.round(performance.now() - started)} ms (${summary})`)
  } finally {
    closeSync(log)
  }
}

export const waitForNextDemo = (home: string, firstLaunch: boolean) => {
  for (const name of [DEMO_READY, DEMO_FAILED, DEMO_VISIBLE])
    rmSync(join(dataOf(home), name), { force: true })

  return waitForMarker(home, firstLaunch ? DEMO_VISIBLE : DEMO_READY)
}

export const demoSeeded = (home: string) => waitForMarker(home, DEMO_READY)

export const demoVisible = (home: string) => waitForMarker(home, DEMO_VISIBLE)

export const gateDemoWindow = (env: NodeJS.ProcessEnv) => {
  const preload = join(import.meta.dirname, "demoWindow.cjs").replaceAll("\\", "/")
  env["NODE_OPTIONS"] = `${env["NODE_OPTIONS"] ?? ""} --require "${preload}"`.trim()
}

export const markDemoVisible = (home: string) => writeFileSync(join(dataOf(home), DEMO_VISIBLE), "")

const waitForMarker = (home: string, marker: string) =>
  new Promise<void>((seeded, failed) => {
    const data = dataOf(home)

    const settle = (outcome: () => void) => {
      clearTimeout(deadline)
      watcher.close()
      outcome()
    }

    const check = () => {
      if (existsSync(join(data, DEMO_FAILED)))
        settle(() =>
          failed(
            new Error(`Seeding the demo failed:\n${readFileSync(join(data, DEMO_FAILED), "utf8")}`),
          ),
        )
      else if (existsSync(join(data, marker))) settle(seeded)
    }

    const watcher = watch(data, (_event, name) => {
      if (name === marker || name === DEMO_FAILED) check()
    })

    const deadline = setTimeout(
      () =>
        settle(() =>
          failed(
            new Error(
              marker === DEMO_VISIBLE && existsSync(join(data, DEMO_READY))
                ? "The demo was seeded but its Dashboard did not show the expected content"
                : `The demo wasn't seeded after ${DEMO_MINUTES} minutes`,
            ),
          ),
        ),
      DEMO_MINUTES * 60_000,
    )

    check()
  })
