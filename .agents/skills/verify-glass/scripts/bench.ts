import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { DEFAULT_SCALE, git, openBaseline } from "./baseline.ts"
import { benchCheck, benchMarkdown, benchResult, type SideName } from "./benchResult.ts"
import { openDevBaseline } from "./devStartup.ts"

const harness = join(import.meta.dirname, "..", "..", "..", "..")

const RUN_ID = "bench"

interface Side {
  readonly name: SideName
  readonly checkout: string
  built?: Awaited<ReturnType<typeof openBaseline>>
  dev?: ReturnType<typeof openDevBaseline>
}

export const bench = async (options: {
  readonly base: string
  readonly head: string
  readonly baseSha: string | undefined
  readonly runner: string
  readonly launches: number
  readonly repeats: number
  readonly out: string
}) => {
  const { launches, repeats, runner, out } = options

  if (!Number.isInteger(launches) || launches < 1)
    throw new Error("--launches is a positive integer")

  if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats is a positive integer")
  const harnessIs = (checkout: string) => relative(harness, checkout) === ""

  if (!harnessIs(options.base) && !harnessIs(options.head))
    throw new Error("Run bench from the base or the head checkout, so the result can name it")

  const startedAt = performance.now()
  const base: Side = { name: "base", checkout: options.base }
  const head: Side = { name: "head", checkout: options.head }

  const alternate = async (what: string, step: (side: Side) => Promise<void>) => {
    for (const side of [base, head]) {
      await step(side).catch((error: Error) => {
        throw new Error(`${side.name}, ${what}: ${error.message}`, { cause: error })
      })
      console.log(`${side.name}: ${what} done`)
    }
  }

  const measureBuilt = async () => {
    try {
      await alternate("fresh launch", async (side) => {
        side.built = await openBaseline({
          checkout: side.checkout,
          id: RUN_ID,
          scale: DEFAULT_SCALE,
          repeats,
          noBuild: true,
        })
        await side.built.quit()
      })

      for (let launch = 1; launch <= launches; launch++)
        await alternate(`launch ${launch} of ${launches}`, async ({ built }) => {
          await built?.measureLaunch()
          await built?.quit()
        })
    } finally {
      await base.built?.close()
      await head.built?.close()
    }
  }

  const measureDev = async () => {
    try {
      await alternate("cold dev:fake", async (side) => {
        side.dev = openDevBaseline({ checkout: side.checkout, id: RUN_ID, scale: undefined })
        await side.dev.cold(0, { reset: false })
      })

      for (let launch = 1; launch <= launches; launch++)
        await alternate(`warm dev:fake ${launch} of ${launches}`, async ({ dev }) => {
          await dev?.warm(launch)
        })
    } finally {
      await base.dev?.close()
      await head.dev?.close()
    }
  }

  const failure = await measureBuilt()
    .then(measureDev)
    .then(
      () => undefined,
      (error: Error) => error,
    )

  const summaries = ({ built, dev }: Side) => ({ built: built?.summary(), dev: dev?.summary() })
  const sides = { base: summaries(base), head: summaries(head) }
  const mergeBaseSha = git(base.checkout, "rev-parse", "HEAD")

  const result = benchResult(
    {
      baseSha: options.baseSha ?? mergeBaseSha,
      headSha: git(head.checkout, "rev-parse", "HEAD"),
      mergeBaseSha,
      harnessSha: git(harness, "rev-parse", "HEAD"),
      harnessFrom: harnessIs(head.checkout) ? "head" : "base",
      runner: { os: process.platform, label: runner },
      scale: DEFAULT_SCALE,
      samples: { launches, rounds: repeats, interleaved: true },
      durationMs: Math.round(performance.now() - startedAt),
    },
    sides,
    failure?.message,
  )

  mkdirSync(out, { recursive: true })

  const files = {
    "bench-result.json": result,
    "bench-check.json": benchCheck(result),
    "base-built.json": sides.base.built,
    "base-dev.json": sides.base.dev,
    "head-built.json": sides.head.built,
    "head-dev.json": sides.head.dev,
  }

  for (const [name, content] of Object.entries(files)) {
    if (content !== undefined)
      writeFileSync(join(out, name), `${JSON.stringify(content, null, 2)}\n`)
  }

  for (const { name, checkout } of [base, head]) {
    for (const log of ["baseline.log", "dev-baseline.log"]) {
      const file = join(checkout, ".verify", RUN_ID, log)

      if (existsSync(file)) copyFileSync(file, join(out, `${name}-${log}`))
    }
  }

  const markdown = benchMarkdown(result)
  writeFileSync(join(out, "bench-summary.md"), markdown)
  console.log(`\n${markdown}\nWritten to ${out}`)

  if (failure !== undefined) throw failure
}
