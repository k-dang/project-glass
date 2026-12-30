#!/usr/bin/env node
import { Predicate, Schema } from "effect"
import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"
import { DEV_BUILD_FOLDER } from "../../../../scripts/devBuild.ts"
import { Cdp } from "../../verify-glass/scripts/cdp.ts"
import { jsClick } from "../../verify-glass/scripts/click.ts"
import { processesMentioning } from "../../verify-glass/scripts/processes.ts"
import {
  evidenceDir,
  fail,
  glassPid,
  listTargets,
  loadRun,
  openWindow,
  root,
  runPaths,
  type RunState,
  stamped,
} from "../../verify-glass/scripts/run.ts"
import { baseline, compare } from "./baseline.ts"
import { bench } from "./bench.ts"
import { devBaseline } from "./devStartup.ts"
import { summarizeHeap, takeHeapSnapshot } from "./heap.ts"
import { formatAreas, formatSummary, type MemorySample, startSampler } from "./memory.ts"
import { profile } from "./profile.ts"
import { record } from "./trace.ts"

const USAGE = `Usage: node .agents/skills/profile-glass/scripts/glass-profile.ts <command> [options]

  memory [--samples <n>] [--interval <ms>] [--gc] [--out <name>]
                                         sample renderer, worker, and process memory to
                                         evidence/<name>.jsonl, then print what moved
  memory --sweep [--dwell <n>] [--interval <ms>] [--gc] [--out <name>]
                                         visit every rail area in turn, sample it while it
                                         settles, then revisit Dashboard and print one row
                                         per area
                                         --gc collects garbage before each sample, so DOM
                                         counts and commit show what is retained, not what
                                         the collector has not reached yet
  heap [--out <name>]                    snapshot the renderer's heap, which freezes the window
                                         meanwhile, and print which objects hold the most memory;
                                         --out keeps evidence/<name>.heapsnapshot, which can hold
                                         private data and the backend's token
  trace [--seconds <n>] [--out <name>]   record the spans that end in the next <n> seconds
                                         (default 30) to evidence/<name>.jsonl, then report
                                         SQL, slowest RPCs, stalls, and streams
  profile [--seconds <n>] [--out <name>] [--invalidations]
                                         record the renderer for <n> seconds (default 30) to
                                         evidence/<name>.trace.json and .cpuprofile, then report
                                         js-click to frame times, long tasks, and CPU self time
                                         --invalidations also names what caused the slowest style
                                         recalculations; its bookkeeping slows the page, so leave
                                         it off when timing
  baseline [--scale <spec>] [--launches <n>] [--repeats <n>] [--out <name>] [--no-build]
                                         launch a demo run, then relaunch it <n> times
                                         (default 8), timing each startup and <repeats> rounds
                                         (default 2) of each named workload; write
                                         .verify/baselines/<name>.json, then stop
  dev-baseline [--rounds <n>] [--scale <spec>] [--out <name>]
                                         time pnpm dev:fake <n> times (default 3) each from
                                         cold caches, a reset, a warm start, a switch to the
                                         permission scenario and a return to everyday; write
                                         .verify/baselines/<name>.json with every sample and
                                         its phases
  compare <a.json> <b.json>              print each baseline number of a and b with its change,
                                         marking changes beyond the noise
  bench --base <checkout> --head <checkout> [--base-sha <sha>] [--runner <label>]
        [--out <folder>]
                                         measure two built checkouts in alternating launches and
                                         judge the second against the first by compare's rule;
                                         write bench-result.json, its summary and check run, and
                                         each side's summaries to <folder>

memory (without --sweep) and heap take --dev to read the window of a running pnpm dev from any
checkout, and --port <n> to choose one of several; evidence goes to .verify/dev/evidence.
memory, heap, trace and profile take --run <id> for a run that verify-glass's glass-verify.ts
launched; it defaults to the only live run.`

const trace = (run: RunState, seconds: number, out: string | undefined) => {
  if (!Number.isFinite(seconds) || seconds <= 0) fail("--seconds is a positive number")
  const spansFile = runPaths(run.id).spans
  const outFile = join(evidenceDir(run.id), `${out ?? stamped("trace")}.jsonl`)

  if (resolve(outFile).toLowerCase() === resolve(spansFile).toLowerCase())
    fail("--out would overwrite the run's evidence/spans.jsonl")

  return record({ spansFile, outFile, seconds })
}

const devWindows = () =>
  processesMentioning(DEV_BUILD_FOLDER).flatMap(({ pid, command }) => {
    const port = /--remote-debugging-port=(\d+)/.exec(command)?.[1]

    return port === undefined || command.includes("--type=")
      ? []
      : [{ pid, port: Number(port), command }]
  })

interface MemoryOptions {
  readonly page: Cdp
  readonly pid: number | undefined
  readonly evidence: string
  readonly samples: string
  readonly interval: string
  readonly dwell: string
  readonly sweep: boolean
  readonly gc: boolean
  readonly out?: string | undefined
}

const sampleMemory = async ({ page, pid, evidence, ...options }: MemoryOptions) => {
  const samples = Number(options.samples)
  const interval = Number(options.interval)
  const dwell = Number(options.dwell)

  if (!Number.isInteger(samples) || samples < 1) fail("--samples is a positive integer")

  if (!Number.isFinite(interval) || interval < 0) fail("--interval is milliseconds")

  if (options.sweep && (!Number.isInteger(dwell) || dwell < 1))
    fail("--dwell is a positive integer")
  const name = options.out ?? stamped("memory")
  const file = join(evidence, `${name}.jsonl`)
  writeFileSync(file, "")
  const sampler = await startSampler(page, pid)
  const started = Date.now()
  const collected: Array<MemorySample> = []
  let seq = 0

  const takeSample = async (label?: string) => {
    if (options.gc) await page.send("HeapProfiler.collectGarbage", Schema.Struct({}))
    const sample = await sampler.sample(++seq, label)
    collected.push(sample)
    writeFileSync(file, `${JSON.stringify(sample)}\n`, { flag: "a" })
    process.stdout.write(".")
  }

  try {
    if (options.sweep) {
      const areas = ["Dashboard", "Reviews", "To-dos", "Threads", "Activity", "Settings"]

      for (const [index, area] of [...areas, "Dashboard"].entries()) {
        const label = index === areas.length ? "Dashboard again" : area
        await jsClick(page, `nav a[aria-label="${area}"]`)
        console.log(`\n${label}: settling`)
        await sleep(2000)

        for (let taken = 0; taken < dwell; taken++) {
          if (taken > 0) await sleep(interval)
          await takeSample(label)
        }
      }
    } else {
      for (let taken = 1; taken <= samples; taken++) {
        const wait = started + (taken - 1) * interval - Date.now()

        if (wait > 0) await sleep(wait)
        await takeSample()
      }
    }
  } finally {
    sampler.close()
  }

  process.stdout.write("\n")

  return console.log(
    options.sweep
      ? formatAreas(collected, file, Date.now() - started)
      : formatSummary(collected, file, Date.now() - started),
  )
}

const inspectHeap = async (page: Cdp, evidence: string, out: string | undefined) => {
  const snapshot = await takeHeapSnapshot(page)

  if (out !== undefined) {
    const file = join(evidence, `${out}.heapsnapshot`)
    writeFileSync(file, snapshot, { mode: 0o600 })
    console.log(`Kept ${file}. Delete it when you are done.\n`)
  }

  console.log(summarizeHeap(snapshot))
}

const openDevWindow = async (port: string | undefined) => {
  const running = devWindows()
  const windows = port === undefined ? running : running.filter((dev) => dev.port === Number(port))

  if (windows.length > 1)
    fail(
      `several dev windows; pass --port <n>\n${windows.map((dev) => `  ${dev.port}  ${dev.command}`).join("\n")}`,
    )

  const dev =
    windows[0] ?? fail("no dev window with a debugging port; restart pnpm dev on current code")

  const target =
    (await listTargets(dev.port)).find(
      ({ type, url }) => type === "page" && url.startsWith("http://127.0.0.1:"),
    ) ?? fail(`pid ${dev.pid} has no Glass window`)

  return {
    pid: dev.pid,
    page: await Cdp.open(target.webSocketDebuggerUrl),
    evidence: evidenceDir("dev"),
  }
}

const openRunWindow = async (run: RunState) => ({
  pid: glassPid(run),
  page: await openWindow(run),
  evidence: evidenceDir(run.id),
})

const main = async (args: Array<string>) => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      run: { type: "string" },
      dev: { type: "boolean", default: false },
      port: { type: "string" },
      samples: { type: "string", default: "30" },
      interval: { type: "string", default: "1000" },
      sweep: { type: "boolean", default: false },
      dwell: { type: "string", default: "4" },
      gc: { type: "boolean", default: false },
      seconds: { type: "string", default: "30" },
      invalidations: { type: "boolean", default: false },
      scale: { type: "string" },
      launches: { type: "string", default: "8" },
      repeats: { type: "string", default: "2" },
      rounds: { type: "string", default: "3" },
      "no-build": { type: "boolean", default: false },
      out: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      "base-sha": { type: "string" },
      runner: { type: "string", default: "local" },
    },
  })

  const [command, first, second] = positionals

  const count = (option: "launches" | "repeats" | "rounds") => {
    const value = Number(values[option])

    return Number.isInteger(value) && value > 0 ? value : fail(`--${option} is a positive integer`)
  }

  const readsMemory = command === "memory" || command === "heap"

  if (values.dev && (!readsMemory || values.sweep))
    fail("--dev only reads: use it with heap, or memory without --sweep")

  if (values.dev ? values.run !== undefined : values.port !== undefined)
    fail("choose a dev window with --dev and --port, or a run with --run")

  switch (command) {
    case undefined:
    case "help":
      return console.log(USAGE)
    case "baseline":
      return baseline({
        scale: values.scale,
        launches: count("launches"),
        repeats: count("repeats"),
        noBuild: values["no-build"],
        out: values.out,
      })
    case "dev-baseline":
      return devBaseline({ rounds: count("rounds"), scale: values.scale, out: values.out })
    case "bench":
      return bench({
        base: resolve(values.base ?? fail("bench needs --base")),
        head: resolve(values.head ?? fail("bench needs --head")),
        baseSha: values["base-sha"],
        runner: values.runner,
        out: resolve(values.out ?? join(root, ".verify", stamped("bench"))),
      })
    case "compare":
      return compare(
        first ?? fail("compare needs two summaries"),
        second ?? fail("compare needs two summaries"),
      )
    case "trace":
      return trace(loadRun(values.run), Number(values.seconds), values.out)
    case "memory":
    case "heap": {
      const target = await (values.dev
        ? openDevWindow(values.port)
        : openRunWindow(loadRun(values.run)))

      try {
        return await (command === "heap"
          ? inspectHeap(target.page, target.evidence, values.out)
          : sampleMemory({ ...target, ...values }))
      } finally {
        target.page.close()
      }
    }

    case "profile": {
      const seconds = Number(values.seconds)

      if (!Number.isFinite(seconds) || seconds <= 0) fail("--seconds is a positive number")
      const run = loadRun(values.run)
      const page = await openWindow(run)

      try {
        return await profile({
          page,
          seconds,
          invalidations: values.invalidations,
          outBase: join(evidenceDir(run.id), values.out ?? stamped("profile")),
          rendererDir: join(runPaths(run.id).state, "apps/desktop/dist/renderer"),
        })
      } finally {
        page.close()
      }
    }

    default:
      return fail(`unknown command ${command}\n\n${USAGE}`)
  }
}

await main(process.argv.slice(2)).catch((error) => {
  console.error(`glass-profile: ${Predicate.isError(error) ? error.message : String(error)}`)
  process.exit(1)
})
