import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { DEFAULT_SCALE, git, openBaseline, type Summary } from "./baseline.ts"
import { benchCheck, benchResult, type SideName } from "./benchResult.ts"
import { openDevBaseline } from "./devStartup.ts"

const harness = join(import.meta.dirname, "..", "..", "..", "..")

const RUN_ID = "bench"

const BUILT_LAUNCHES = 6

const ROUNDS = 2

const DEV_LAUNCHES = 3

const LIMIT_MINUTES = 15

const HOST_EXIT_GRACE_MS = 90_000

interface Run {
  readonly prepare: () => Promise<void>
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

  return {
    ...run,
    prepare: run.quit,
    measure: async () => {
      await run.measureLaunch()
      await run.quit()
    },
  }
}

const openDev = async (checkout: string): Promise<Run> => {
  const run = await openDevBaseline({
    checkout,
    id: RUN_ID,
    scale: undefined,
    waitForExitMs: HOST_EXIT_GRACE_MS,
    sharesSnapshots: true,
  })

  return { ...run, prepare: () => run.cold(0, { reset: false }), measure: run.warm }
}

const closeRuns = async (runs: Map<SideName, Run>) => {
  const closed = await Promise.allSettled(Array.from(runs.values(), (run) => run.close()))

  for (const result of closed) if (result.status === "rejected") throw result.reason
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
        const run = await open(checkout)
        runs.set(side, run)
        await run.prepare()
      })

      for (let launch = 1; launch <= launches; launch++)
        await alternate(`${what} launch ${launch} of ${launches}`, async (side) =>
          runs.get(side)?.measure(launch),
        )
    } finally {
      await closeRuns(runs)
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
}
