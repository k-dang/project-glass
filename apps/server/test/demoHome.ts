import { spawnSync } from "node:child_process"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, watch } from "node:fs"
import { join } from "node:path"

export const DEMO_READY = "demo-ready"

export const DEMO_FAILED = "demo-failed"

export const DEMO_PREPARED = "demo-prepared"

export const PREPARE_LOG = "prepare.log"

const DEMO_MINUTES = 5

const dataOf = (home: string) => join(home, ".project-glass")

// WARNING: The desktop gives the fake backend 20 seconds to report ready, too little to seed the demo without a snapshot, so launchers seed it into the home first.
export const prepareFakeHome = (env: NodeJS.ProcessEnv) => {
  const home = env["GLASS_HOME"]

  if (home === undefined) throw new Error("Preparing a fake Glass home needs GLASS_HOME")

  const data = dataOf(home)
  const marker = join(data, DEMO_PREPARED)
  const alreadyPrepared = existsSync(marker)
  const logFile = join(data, PREPARE_LOG)
  mkdirSync(data, { recursive: true })
  console.log(`Preparing the demo; its log is ${logFile}`)
  const log = openSync(logFile, "a")

  try {
    const started = performance.now()

    const prepared = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "..", "dist-fake", "fakeBackend.mjs"), "--prepare"],
      { env, stdio: ["ignore", log, log], timeout: DEMO_MINUTES * 60_000 },
    )

    if (prepared.status !== 0)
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

export const waitForNextDemo = (home: string) => {
  for (const name of [DEMO_READY, DEMO_FAILED]) rmSync(join(dataOf(home), name), { force: true })

  return demoSeeded(home)
}

export const demoSeeded = (home: string) =>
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
      else if (existsSync(join(data, DEMO_READY))) settle(seeded)
    }

    const watcher = watch(data, (_event, name) => {
      if (name === DEMO_READY || name === DEMO_FAILED) check()
    })

    const deadline = setTimeout(
      () => settle(() => failed(new Error(`The demo wasn't seeded after ${DEMO_MINUTES} minutes`))),
      DEMO_MINUTES * 60_000,
    )

    check()
  })
