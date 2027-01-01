import { spawn } from "node:child_process"
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createInterface } from "node:readline"
import { finished } from "node:stream/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { removeFolder } from "../../../../apps/server/test/glassHome.ts"
import { devBuildDist, devBuildManifest } from "../../../../scripts/devBuild.ts"
import { hideAutomatedWindows } from "../../../../scripts/electronLaunch.ts"
import { type DevSample, round as tenths, saveBaseline, summarize } from "./baseline.ts"
import { processesMentioning, killTree } from "../../verify-glass/scripts/processes.ts"
import { stamped } from "../../verify-glass/scripts/run.ts"

const root = join(import.meta.dirname, "..", "..", "..", "..")

const appsIn = (checkout: string) => [
  join(checkout, "apps", "desktop"),
  join(checkout, "apps", "server"),
]

const LINE_TIMEOUT_MS = 10 * 60_000

const STOP_TIMEOUT_MS = 60_000

type Sample = typeof DevSample.Type

type Transition = Sample["transition"]

interface Line {
  readonly at: number
  readonly text: string
}

const cacheState = (checkout: string, snapshots: string) => ({
  devBuilds: appsIn(checkout).every((app) => existsSync(devBuildManifest(app))),
  snapshot:
    existsSync(snapshots) &&
    readdirSync(snapshots).some((name) => existsSync(join(snapshots, name, "snapshot.json"))),
})

const startLauncher = (
  checkout: string,
  scenario: Sample["scenario"],
  env: NodeJS.ProcessEnv,
  log: NodeJS.WritableStream,
) => {
  const startedAt = performance.now()
  log.write(`\n=== ${new Date().toISOString()} dev:fake --scenario ${scenario}\n`)

  const child = spawn(
    process.execPath,
    [
      join(checkout, "scripts", "dev.ts"),
      "--fake",
      ...(hideAutomatedWindows ? ["--background"] : []),
      "--scenario",
      scenario,
    ],
    {
      cwd: checkout,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    },
  )

  const lines: Array<Line> = []
  const listeners = new Set<() => void>()
  let exitCode: number | null | undefined

  const pipes = [child.stdout, child.stderr].filter((piped) => piped !== null)

  const exited = new Promise<void>((resolve) =>
    child.once("exit", (code) => {
      exitCode = code

      for (const pipe of pipes) pipe.destroy()

      for (const listener of listeners) listener()
      resolve()
    }),
  )

  for (const stream of pipes) {
    createInterface({ input: stream }).on("line", (text) => {
      const at = performance.now()
      lines.push({ at, text })
      log.write(
        `${Math.round(at - startedAt)
          .toString()
          .padStart(7)} ${text}\n`,
      )

      for (const listener of listeners) listener()
    })
  }

  const next = (pattern: RegExp, from: number) =>
    new Promise<Line>((resolve, reject) => {
      const settle = (outcome: () => void) => {
        clearTimeout(deadline)
        listeners.delete(check)
        outcome()
      }

      let scanned = from

      const check = () => {
        const found = lines.slice(scanned).find((line) => pattern.test(line.text))
        scanned = lines.length

        if (found) return settle(() => resolve(found))

        if (exitCode !== undefined)
          settle(() =>
            reject(new Error(`dev:fake exited with code ${exitCode} before printing ${pattern}`)),
          )
      }

      const deadline = setTimeout(
        () =>
          settle(() =>
            reject(
              new Error(
                `dev:fake printed nothing matching ${pattern} in ${LINE_TIMEOUT_MS / 60_000} minutes`,
              ),
            ),
          ),
        LINE_TIMEOUT_MS,
      )

      listeners.add(check)
      check()
    })

  const stop = async () => {
    if (exitCode !== undefined) return

    if (child.connected) child.disconnect()

    const timer = new Promise<"late">((resolve) =>
      setTimeout(() => resolve("late"), STOP_TIMEOUT_MS).unref(),
    )

    if ((await Promise.race([exited, timer])) === "late") {
      if (child.pid !== undefined) killTree(child.pid)
      await exited
      throw new Error(
        `dev:fake did not stop within ${STOP_TIMEOUT_MS / 1000}s of disconnecting; its tree was killed`,
      )
    }
  }

  const reset = () => {
    const at = performance.now()
    child.send("reset")

    return at
  }

  return { startedAt, lines, next, stop, reset }
}

type Launcher = ReturnType<typeof startLauncher>

const numberIn = (text: string | undefined, pattern: RegExp) => {
  const match = text === undefined ? null : pattern.exec(text)

  return match ? Number(match[1]) : undefined
}

type Phase =
  | "quitMs"
  | "retireMs"
  | "desktopBuildMs"
  | "serverBuildMs"
  | "preparationMs"
  | "restoreMs"
  | "snapshotSaveMs"
  | "servicesMs"
  | "electronMs"
  | "permissionRequestMs"
  | "windowMs"

type Phases = Record<Phase, number | undefined>

const EXPECTED: Record<Transition, ReadonlyArray<Phase>> = {
  cold: [
    "desktopBuildMs",
    "serverBuildMs",
    "preparationMs",
    "servicesMs",
    "electronMs",
    "windowMs",
  ],
  reset: [
    "quitMs",
    "retireMs",
    "preparationMs",
    "restoreMs",
    "servicesMs",
    "electronMs",
    "windowMs",
  ],
  warm: [
    "desktopBuildMs",
    "serverBuildMs",
    "preparationMs",
    "restoreMs",
    "servicesMs",
    "electronMs",
    "windowMs",
  ],
  switch: [
    "desktopBuildMs",
    "serverBuildMs",
    "preparationMs",
    "servicesMs",
    "permissionRequestMs",
    "electronMs",
    "windowMs",
  ],
  return: [
    "desktopBuildMs",
    "serverBuildMs",
    "preparationMs",
    "restoreMs",
    "servicesMs",
    "electronMs",
    "windowMs",
  ],
}

const measure = async (
  launcher: Launcher,
  from: number,
  startAt: number,
  transition: Transition,
) => {
  const settled = await launcher.next(/^\[dev\] Ready:/, from)
  const window = launcher.lines.slice(from, launcher.lines.indexOf(settled) + 1)
  const find = (pattern: RegExp) => window.find((line) => pattern.test(line.text))
  const visible = find(/^\[dev\] Demo window visible at /)

  if (visible === undefined) throw new Error("The launcher was Ready without a visible demo window")
  const since = (line: Line | undefined) => (line === undefined ? undefined : line.at - startAt)

  const desktop = find(/^\[dev\] Vite and desktop available at /)
  const services = find(/^Starting local demo services/)
  const prepared = find(/^Demo prepared in \d+ ms \(/)
  const electron = find(/^\[dev\] Starting Electron at /)
  const quit = find(/^\[dev\] Resetting demo/)
  const preparation = prepared && /\((.*)\)$/.exec(prepared.text)?.[1]
  const permission = find(/^Permission request ready in /)

  const phases: Phases = {
    quitMs: since(quit),
    retireMs: quit && services ? services.at - quit.at : undefined,
    desktopBuildMs: since(desktop),
    serverBuildMs: transition === "reset" ? undefined : since(services),
    preparationMs: prepared && services ? prepared.at - services.at : undefined,
    restoreMs: numberIn(preparation, /snapshot restored in (\d+) ms/),
    snapshotSaveMs: numberIn(preparation, /snapshot saved in (\d+) ms/),
    servicesMs: numberIn(preparation, /\bservices (\d+) ms/),
    electronMs: since(electron),
    permissionRequestMs: numberIn(permission?.text, /ready in (\d+) ms/),
    windowMs: electron ? visible.at - electron.at : undefined,
  }

  const missing = EXPECTED[transition].filter((name) => phases[name] === undefined)

  if (missing.length > 0)
    throw new Error(
      `No ${missing.join(", ")} in the launcher's output; if its lines changed, update the patterns in devStartup.ts`,
    )

  return {
    readyMs: tenths(visible.at - startAt),
    settledMs: tenths(settled.at - startAt),
    phases: Object.fromEntries(
      Object.entries(phases).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, tenths(value)]],
      ),
    ),
  }
}

const sampleLine = ({ round, transition, scenario, cache, readyMs, settledMs, phases }: Sample) =>
  `Round ${round} ${transition} (${scenario}, dev builds ${cache.devBuilds ? "cached" : "cold"}, snapshot ${cache.snapshot ? "cached" : "none"}): ` +
  Object.entries({ readyMs, settledMs, ...phases })
    .map(([name, value]) => `${name} ${Math.round(value)}`)
    .join(", ")

export const openDevBaseline = async (options: {
  readonly checkout: string
  readonly id: string
  readonly scale: string | undefined
  readonly waitForExitMs?: number
  readonly sharesSnapshots?: boolean
}) => {
  const { checkout, id, scale, waitForExitMs = 0, sharesSnapshots = false } = options
  const deadline = Date.now() + waitForExitMs

  for (;;) {
    const running = processesMentioning(checkout)

    if (running.length === 0) break

    if (Date.now() >= deadline)
      throw new Error(
        `Stop the Node and Electron processes sharing builds in ${checkout} (PIDs ${running.map(({ pid }) => pid).join(", ")}) before measuring dev:fake`,
      )
    await sleep(500)
  }

  const runDir = join(checkout, ".verify", id)
  const tmp = join(runDir, "tmp")
  const snapshotRoot = sharesSnapshots ? tmpdir() : tmp
  const snapshots = join(snapshotRoot, "glass-demo-snapshots")
  mkdirSync(tmp, { recursive: true })
  const log = createWriteStream(join(runDir, "dev-baseline.log"), { flags: "a" })

  const environment = (scenario: Sample["scenario"]) => {
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("GLASS_")),
      ),
      TEMP: tmp,
      TMP: tmp,
      TMPDIR: tmp,
      GLASS_DEMO_TEMP_ROOT: snapshotRoot,
    }

    if (scale !== undefined && scenario === "everyday") env["GLASS_FAKE_SCALE"] = scale

    return env
  }

  const samples: Array<Sample> = []

  const record = (sample: Sample) => {
    samples.push(sample)
    console.log(sampleLine(sample))
  }

  const session = async (
    round: number,
    transition: Transition,
    scenario: Sample["scenario"],
    reset = false,
  ) => {
    const cache = cacheState(checkout, snapshots)
    const launcher = startLauncher(checkout, scenario, environment(scenario), log)

    try {
      record({
        round,
        transition,
        scenario,
        cache,
        ...(await measure(launcher, 0, launcher.startedAt, transition)),
      })

      if (reset) {
        const resetCache = cacheState(checkout, snapshots)
        const from = launcher.lines.length
        const measured = await measure(launcher, from, launcher.reset(), "reset")
        record({ round, transition: "reset", scenario, cache: resetCache, ...measured })
      }
    } finally {
      await launcher.stop()
    }
  }

  return {
    cold: (round: number, { reset }: { readonly reset: boolean }) => {
      for (const app of appsIn(checkout))
        rmSync(devBuildDist(app), { recursive: true, force: true })

      if (!sharesSnapshots) rmSync(snapshots, { recursive: true, force: true })

      return session(round, "cold", "everyday", reset)
    },
    warm: (round: number) => session(round, "warm", "everyday"),
    switch: (round: number) => session(round, "switch", "permission"),
    return: (round: number) => session(round, "return", "everyday"),
    close: async () => {
      try {
        await finished(log.end())
      } finally {
        await removeFolder(tmp).catch((error: Error) =>
          console.error(`Could not remove ${tmp}: ${String(error)}`),
        )
      }
    },
    summary: () => {
      const metrics: Record<string, Array<number>> = {}

      for (const { transition, readyMs, settledMs, phases } of samples) {
        for (const [name, value] of Object.entries({ readyMs, settledMs, ...phases }))
          (metrics[`${transition}.${name}`] ??= []).push(value)
      }

      return summarize(checkout, {
        launcher: "dev",
        scale: scale ?? "default",
        rounds: Math.max(0, ...samples.map(({ round }) => round)),
        platform: `${process.platform} ${process.arch}`,
        samples,
        metrics,
      })
    },
  }
}

export const devBaseline = async (options: {
  readonly rounds: number
  readonly scale: string | undefined
  readonly out: string | undefined
}) => {
  const { rounds, scale } = options
  const id = options.out ?? stamped("dev-baseline")
  const run = await openDevBaseline({ checkout: root, id, scale })

  console.log(
    `Dev baseline ${id}: ${rounds} rounds of cold, reset, warm, switch and return; scale ${scale ?? "default"}; log in ${join(root, ".verify", id, "dev-baseline.log")}`,
  )

  try {
    for (let round = 1; round <= rounds; round++) {
      await run.cold(round, { reset: true })
      await run.warm(round)
      await run.switch(round)
      await run.return(round)
    }
  } finally {
    await run.close()
  }

  saveBaseline(id, run.summary())
}
