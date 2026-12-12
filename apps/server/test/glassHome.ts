import { Schema } from "effect"
import { spawnSync } from "node:child_process"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, watch } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import {
  HOST_TOKEN_HEADER,
  hostRecordPath,
  RecordedHost,
  SHUTDOWN_PATH,
} from "../src/agentHost/hostAddress.ts"

export const stopAgentHost = async (home: string) => {
  const record = hostRecordPath(join(home, ".project-glass"))

  if (!existsSync(record)) return

  const { port, token } = Schema.decodeUnknownSync(RecordedHost)(readFileSync(record, "utf8"))

  await fetch(`http://127.0.0.1:${port}${SHUTDOWN_PATH}`, {
    method: "POST",
    headers: { [HOST_TOKEN_HEADER]: token },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined)
}

// WARNING: On Windows the folder stays locked until the stopped host and its agents exit, and exiting Claude Code processes still write session files into it, so rm retries.
export const removeFolder = (folder: string) =>
  rm(folder, { recursive: true, force: true, maxRetries: 20 })

export const DEMO_READY = "demo-ready"

export const DEMO_FAILED = "demo-failed"

export const DEMO_PREPARED = "demo-prepared"

export const PREPARE_LOG = "prepare.log"

export const demoSeeded = (home: string) =>
  new Promise<void>((seeded, failed) => {
    const data = join(home, ".project-glass")

    const check = () => {
      if (existsSync(join(data, DEMO_FAILED))) {
        watcher.close()
        failed(
          new Error(`Seeding the demo failed:\n${readFileSync(join(data, DEMO_FAILED), "utf8")}`),
        )
      } else if (existsSync(join(data, DEMO_READY))) {
        watcher.close()
        seeded()
      }
    }

    const watcher = watch(data, (_event, name) => {
      if (name === DEMO_READY || name === DEMO_FAILED) check()
    })

    check()
  })

export const removeGlassHome = async (home: string) => {
  await stopAgentHost(home)
  await removeFolder(home)
}

const PREPARE_MINUTES = 5

// WARNING: The desktop gives the fake backend 20 seconds to report ready, too little to seed the demo without a snapshot, so launchers seed it into the home first.
export const prepareFakeHome = (env: NodeJS.ProcessEnv) => {
  const home = env["GLASS_HOME"]

  if (home === undefined) throw new Error("Preparing a fake Glass home needs GLASS_HOME")

  const data = join(home, ".project-glass")
  mkdirSync(data, { recursive: true })
  const log = openSync(join(data, PREPARE_LOG), "a")

  try {
    const prepared = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "..", "dist-fake", "fakeBackend.mjs"), "--prepare"],
      {
        env: { ...env, GLASS_PORT: "0", GLASS_TOKEN: "prepare" },
        stdio: ["ignore", log, log],
        timeout: PREPARE_MINUTES * 60_000,
      },
    )

    if (prepared.status !== 0)
      throw new Error(
        `Preparing the fake Glass home failed or took over ${PREPARE_MINUTES} minutes; see ${join(data, PREPARE_LOG)}`,
      )
  } finally {
    closeSync(log)
  }
}
