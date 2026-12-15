import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { DEFAULT_SCALE, git, openBaseline, type Summary } from "./baseline.ts"
import { benchCheck, benchResult, type SideName } from "./benchResult.ts"
import { openDevBaseline } from "./devStartup.ts"
import { checkoutProcesses } from "./processes.ts"

const harness = join(import.meta.dirname, "..", "..", "..", "..")

const RUN_ID = "bench"

const BUILT_LAUNCHES = 6

const ROUNDS = 2

const DEV_LAUNCHES = 3

const LIMIT_MINUTES = 15

const LEFTOVERS_LIMIT_MS = 90_000

interface Run {
  readonly measure: (launch: number) => Promise<void>
  readonly close: () => Promise<void>
  readonly summary: () => Summary
}

const openBuilt = async (checkout: string): Promise<Run> => {
  const run = await openBaseline({
    checkout,
    id: RUN_ID,
    scale: DEFAULT_SCALE,
    repeats: ROUNDS,
    noBuild: true,
    traceSpans: false,
  })

  await run.quit()

  return {
    ...run,
    measure: async () => {
      await run.measureLaunch()
      await run.quit()
    },
  }
}

// WARNING: An agent host can outlive its Glass by up to a minute before it stops itself (apps/server/src/agentHost/forgotten.ts).
const leftoversGone = async (checkout: string) => {
  const deadline = Date.now() + LEFTOVERS_LIMIT_MS

  while (checkoutProcesses(checkout).length > 0 && Date.now() < deadline) await sleep(500)
}

const openDev = async (checkout: string): Promise<Run> => {
  await leftoversGone(checkout)
  const run = openDevBaseline({ checkout, id: RUN_ID, scale: undefined })

  await run.cold(0, { reset: false }).catch(async (error: Error) => {
    await run.close()
    throw error
  })

  return { ...run, measure: run.warm }
}

export const bench = async (options: {
  readonly base: string
  readonly head: string
  readonly baseSha: string | undefined
  readonly runner: string
  readonly out: string
}) => {
  const { base, head, runner, out } = options
  const harnessIs = (checkout: string) => relative(harness, checkout) === ""

  if (!harnessIs(base) && !harnessIs(head))
    throw new Error("Run bench from the base or the head checkout, so the result can name it")

  const startedAt = performance.now()

  const sides = [
    ["base", base],
    ["head", head],
  ] as const satisfies ReadonlyArray<readonly [SideName, string]>

  const alternate = async (
    what: string,
    step: (side: SideName, checkout: string) => Promise<void>,
  ) => {
    for (const [side, checkout] of sides) {
      await step(side, checkout).catch((error: Error) => {
        throw new Error(`${side}, ${what}: ${error.message}`, { cause: error })
      })
      console.log(`${side}: ${what} done`)
    }
  }

  const built = new Map<SideName, Run>()
  const dev = new Map<SideName, Run>()

  const measure = async (
    what: string,
    runs: Map<SideName, Run>,
    launches: number,
    open: (checkout: string) => Promise<Run>,
  ) => {
    try {
      await alternate(`${what} unmeasured first launch`, async (side, checkout) => {
        runs.set(side, await open(checkout))
      })

      for (let launch = 1; launch <= launches; launch++)
        await alternate(`${what} launch ${launch} of ${launches}`, async (side) =>
          runs.get(side)?.measure(launch),
        )
    } finally {
      for (const run of runs.values()) await run.close()
    }
  }

  const measureAll = async () => {
    await measure("built app", built, BUILT_LAUNCHES, openBuilt)
    await measure("warm dev:fake", dev, DEV_LAUNCHES, openDev)
  }

  const limit = new Promise<never>((_resolve, reject) => {
    setTimeout(
      () => reject(new Error(`measuring took over ${LIMIT_MINUTES} minutes`)),
      LIMIT_MINUTES * 60_000,
    ).unref()
  })

  const failure = await Promise.race([measureAll(), limit]).then(
    () => undefined,
    (error: Error) => error,
  )

  const summaries = (side: SideName) => ({
    built: built.get(side)?.summary(),
    dev: dev.get(side)?.summary(),
  })

  const measured = { base: summaries("base"), head: summaries("head") }
  const mergeBaseSha = git(base, "rev-parse", "HEAD")

  const result = benchResult(
    {
      baseSha: options.baseSha ?? mergeBaseSha,
      headSha: git(head, "rev-parse", "HEAD"),
      mergeBaseSha,
      harnessSha: git(harness, "rev-parse", "HEAD"),
      harnessFrom: harnessIs(head) ? "head" : "base",
      runner: { os: process.platform, label: runner },
      scale: DEFAULT_SCALE,
      samples: {
        launches: BUILT_LAUNCHES,
        rounds: ROUNDS,
        devLaunches: DEV_LAUNCHES,
        interleaved: true,
      },
      durationMs: Math.round(performance.now() - startedAt),
    },
    measured,
    failure?.message,
  )

  const check = benchCheck(result)
  mkdirSync(out, { recursive: true })

  const files = {
    "bench-result.json": result,
    "bench-check.json": check,
    "base-built.json": measured.base.built,
    "base-dev.json": measured.base.dev,
    "head-built.json": measured.head.built,
    "head-dev.json": measured.head.dev,
  }

  for (const [name, content] of Object.entries(files)) {
    if (content !== undefined)
      writeFileSync(join(out, name), `${JSON.stringify(content, null, 2)}\n`)
  }

  for (const [side, checkout] of sides) {
    for (const log of ["baseline.log", "dev-baseline.log"]) {
      const file = join(checkout, ".verify", RUN_ID, log)

      if (existsSync(file)) copyFileSync(file, join(out, `${side}-${log}`))
    }
  }

  console.log(`\n${check.output.summary}\nWritten to ${out}`)

  if (failure !== undefined) throw failure

  // WARNING: A process that outlives its dev:fake launcher holds the launcher's output pipe open, which keeps Node running.
  process.exit()
}
