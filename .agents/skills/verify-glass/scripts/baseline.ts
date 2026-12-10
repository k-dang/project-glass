import { Schema } from "effect"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { Cdp, cdpJson } from "./cdp.ts"
import { startSampler } from "./memory.ts"
import { listenerPid } from "./processes.ts"
import { table } from "./table.ts"
import { readWindow, spansSize } from "./trace.ts"

const root = join(import.meta.dirname, "..", "..", "..", "..")
const helper = join(import.meta.dirname, "glass-verify.ts")
const baselinesDir = join(root, ".verify", "baselines")
const RENDERER_URL = "glass://app/index.html"

const DEFAULT_SCALE = "threads=500,turns=40,files=150"
const SETTLE_MS = 2000
const READY_TIMEOUT_MS = 60_000

type Numbers = Readonly<Record<string, number>>

interface GlassWindow {
  readonly page: Cdp
  readonly cdpPort: number
}

/** Starts as the workload's action begins; the function it returns reads its numbers once the window has settled. */
type Measurement = (spansFile: string) => (window: GlassWindow) => Promise<Numbers>

const spans: Measurement = (spansFile) => {
  const fromByte = spansSize(spansFile)
  const fromMs = Date.now()
  return async () => {
    const { summary } = await readWindow(spansFile, fromByte, fromMs)
    return {
      sqlStatements: summary.sql.reduce((sum, group) => sum + group.calls, 0),
      sqlMs: summary.sql.reduce((sum, group) => sum + group.totalMs, 0),
      slowestRpcMs: summary.rpcs[0]?.durationMs ?? 0,
      longestStallMs: summary.stalls[0]?.delayMs ?? 0,
      streamLaterKB: summary.streams.reduce((sum, stream) => sum + stream.laterBytes, 0) / 1024,
    }
  }
}

const MB = 1024 * 1024

const memory: Measurement = () => async ({ page, cdpPort }) => {
  await page.send("HeapProfiler.collectGarbage", Schema.Struct({}))
  const sampler = await startSampler(page, listenerPid(cdpPort))
  try {
    const sample = await sampler.sample(1)
    return {
      heapMB: sample.renderer.heap.usedSize / MB,
      domNodes: sample.renderer.dom.nodes,
      rendererPrivateMB:
        sample.processes
          .filter((process) => process.role === "renderer")
          .reduce((sum, process) => sum + process.private, 0) / MB,
    }
  } finally {
    sampler.close()
  }
}

const MEASUREMENTS: ReadonlyArray<Measurement> = [spans, memory]

interface Step {
  readonly selector: string
  readonly text?: string
  readonly ready: string
}

/** Each step clicks, then waits for `ready`; only the last step is measured. */
interface Workload {
  readonly name: string
  readonly steps: ReadonlyArray<Step>
}

const someWith = (selector: string, text: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].some((element) => element.textContent.includes(${JSON.stringify(text)}))`

const rail = (area: string) => `nav a[aria-label="${area}"]`

const THREAD_LINK = 'nav[aria-label="Threads list"] a[href*="#/threads/"]'
const WIDE_PR = "Wide change across"

const STARTUP_READY = `(document.body?.textContent ?? "").includes("Reply to the review thread")`

const toThreads: Step = {
  selector: rail("Threads"),
  ready: someWith(THREAD_LINK, "scale/"),
}

const WORKLOADS: ReadonlyArray<Workload> = [
  { name: "threads-list", steps: [toThreads] },
  {
    name: "open-thread",
    steps: [
      toThreads,
      {
        selector: THREAD_LINK,
        text: "scale/",
        ready: `document.body.textContent.includes("Everything passes locally")`,
      },
    ],
  },
  {
    name: "pr-changes",
    steps: [
      { selector: rail("Reviews"), ready: someWith("li button", WIDE_PR) },
      { selector: "li button", text: WIDE_PR, ready: someWith('[role="tab"]', "Changes") },
      {
        selector: '[role="tab"]',
        text: "Changes",
        ready: `[...document.querySelectorAll("diffs-container")].some((diffs) => diffs.shadowRoot?.textContent.includes("// changed"))`,
      },
    ],
  },
]

/** Glass reopens a PR on its last tab and the Dashboard shows the last place, so every launch ends the same way. */
const RESET: ReadonlyArray<Step> = [
  {
    selector: "[role=\"tab\"]",
    text: "Overview",
    ready: someWith("[role=\"tab\"][aria-selected=\"true\"]", "Overview"),
  },
  { selector: rail("Dashboard"), ready: STARTUP_READY },
]

// Checks `ready` once a frame, then resolves after the frame that shows it has painted.
const whenReady = (ready: string) => `new Promise((resolve) => {
  const check = () => {
    if (!(${ready})) return requestAnimationFrame(check)
    requestAnimationFrame(() => setTimeout(() => resolve(performance.now())))
  }
  check()
})`

const stepScript = ({ selector, text = "", ready }: Step, measured: boolean) => `(async () => {
  const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) =>
    element.textContent.includes(${JSON.stringify(text)}),
  )
  if (target === undefined) throw new Error(${JSON.stringify(`nothing matches ${selector} with "${text}"`)})
  if (${measured} && (${ready})) throw new Error("the workload's content was already shown before its click")
  const clickedAt = performance.now()
  target.click()
  return (await ${whenReady(ready)}) - clickedAt
})()`

const startupScript = `(() => {
  if (${STARTUP_READY}) throw new Error("the window already showed its content when measuring began")
  return ${whenReady(STARTUP_READY)}.then((content) => ({
    origin: performance.timeOrigin,
    firstPaint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1,
    content,
  }))
})()`

const StartupTimes = Schema.Struct({ origin: Schema.Number, firstPaint: Schema.Number, content: Schema.Number })

const runStep = (page: Cdp, step: Step, measured: boolean) =>
  page.evaluate(stepScript(step, measured), Schema.Number, READY_TIMEOUT_MS)

const measure = async (
  spansFile: string,
  action: () => Promise<{ readonly window: GlassWindow; readonly timing: Numbers }>,
) => {
  const finishers = MEASUREMENTS.map((measurement) => measurement(spansFile))
  const { window, timing } = await action()
  await sleep(SETTLE_MS)
  const numbers = [timing]
  for (const finish of finishers) numbers.push(await finish(window))
  return { window, numbers: Object.assign({}, ...numbers) as Numbers }
}

const runWorkload = async (window: GlassWindow, spansFile: string, { name, steps }: Workload) => {
  const setup = steps.slice(0, -1)
  const last = steps.at(-1)!
  try {
    for (const step of setup) await runStep(window.page, step, false)
    const { numbers } = await measure(spansFile, async () => ({
      window,
      timing: { readyMs: await runStep(window.page, last, true) },
    }))
    return numbers
  } catch (error) {
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

const RunFile = Schema.fromJsonString(Schema.Struct({ cdpPort: Schema.Int, launchedAt: Schema.Number }))

const readRun = (id: string) => {
  try {
    return Schema.decodeUnknownSync(RunFile)(
      readFileSync(join(root, ".verify", id, "state", "run.json"), "utf8"),
    )
  } catch {
    return undefined
  }
}

const CdpTarget = Schema.Struct({ type: Schema.String, url: Schema.String, webSocketDebuggerUrl: Schema.String })

const openWindow = async (cdpPort: number) => {
  const targets = await cdpJson(
    `http://127.0.0.1:${cdpPort}/json/list`,
    Schema.Array(CdpTarget),
  ).catch(() => [])
  const target = targets.find(
    (candidate) => candidate.type === "page" && candidate.url.split("#", 1)[0] === RENDERER_URL,
  )
  return target && Cdp.open(target.webSocketDebuggerUrl).catch(() => undefined)
}

const runHelper = (args: ReadonlyArray<string>, log: string) =>
  new Promise<void>((resolve, reject) => {
    const out = openSync(log, "a")
    const child = spawn(process.execPath, [helper, ...args], {
      cwd: root,
      stdio: ["ignore", out, out],
      windowsHide: true,
    })
    child.once("error", reject)
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`\`${args.join(" ")}\` failed; see ${log}`)),
    )
  })

// The window's target can appear before its first document does, and that document's context replaces the one evaluated in.
const startupTimes = async (page: Cdp): Promise<typeof StartupTimes.Type> => {
  try {
    return await page.evaluate(startupScript, StartupTimes, READY_TIMEOUT_MS)
  } catch (error) {
    if (!(error instanceof Error && /execution context/i.test(error.message))) throw error
    await sleep(20)
    return startupTimes(page)
  }
}

/** Starts Glass with `start` and times it from Electron's spawn, so it must connect while the window is still loading. */
const startup = async (id: string, spansFile: string, start: () => Promise<void>) => {
  const previous = readRun(id)?.launchedAt ?? 0
  let failure: unknown
  const starting = start().catch((error: unknown) => {
    failure = error
  })
  const measured = await measure(spansFile, async () => {
    for (;;) {
      if (failure !== undefined) throw failure
      const run = readRun(id)
      const page = run !== undefined && run.launchedAt > previous ? await openWindow(run.cdpPort) : undefined
      if (page !== undefined) {
        const times = await startupTimes(page)
        return {
          window: { page, cdpPort: run!.cdpPort },
          timing: {
            windowMs: times.origin - run!.launchedAt,
            firstPaintMs: times.origin + times.firstPaint - run!.launchedAt,
            contentMs: times.origin + times.content - run!.launchedAt,
          },
        }
      }
      await sleep(20)
    }
  })
  await starting
  if (failure !== undefined) throw failure
  return measured
}

const Summary = Schema.Struct({
  commit: Schema.String,
  dirty: Schema.Boolean,
  at: Schema.String,
  scale: Schema.String,
  launches: Schema.Int,
  metrics: Schema.Record(Schema.String, Schema.Array(Schema.Number)),
})

type Summary = typeof Summary.Type

const git = (...args: Array<string>) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim()

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

const shown = (value: number) => (Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1))

const round = (value: number) => Math.round(value * 10) / 10

export const baseline = async (options: {
  readonly scale: string | undefined
  readonly launches: number
  readonly noBuild: boolean
  readonly out: string | undefined
}) => {
  const { launches } = options
  if (!Number.isInteger(launches) || launches < 2) throw new Error("--launches is at least 2: one cold, the rest warm")
  const scale = options.scale ?? DEFAULT_SCALE
  const id = options.out ?? `baseline-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`
  const runDir = join(root, ".verify", id)
  const spansFile = join(runDir, "evidence", "spans.jsonl")
  const log = join(runDir, "baseline.log")
  mkdirSync(runDir, { recursive: true })
  mkdirSync(baselinesDir, { recursive: true })

  const warm: Record<string, Array<number>> = {}
  const cold: Record<string, Array<number>> = {}
  const add = (into: Record<string, Array<number>>, prefix: string, numbers: Numbers) => {
    for (const [key, value] of Object.entries(numbers)) (into[`${prefix}${key}`] ??= []).push(round(value))
  }

  console.log(`Baseline ${id} at scale ${scale}: ${launches} launches, the first cold; log in ${log}`)
  try {
    for (let launch = 0; launch < launches; launch++) {
      const first = launch === 0
      const { window, numbers } = await startup(id, spansFile, () =>
        runHelper(
          first
            ? ["launch", "--backend", "fake", "--scale", scale, "--run", id, ...(options.noBuild ? ["--no-build"] : [])]
            : ["relaunch", "--run", id],
          log,
        ),
      )
      try {
        if (first) add(cold, "cold.startup.", numbers)
        else add(warm, "startup.", numbers)
        // The cold launch runs the workloads unrecorded too, so every warm launch reopens the same places.
        for (const workload of WORKLOADS) {
          const measured = await runWorkload(window, spansFile, workload)
          if (!first) add(warm, `${workload.name}.`, measured)
        }
        for (const step of RESET) await runStep(window.page, step, false)
      } finally {
        window.page.close()
      }
      console.log(`Launch ${launch + 1} of ${launches} (${first ? "cold" : "warm"}) measured`)
    }
  } finally {
    await runHelper(["stop", "--run", id], log).catch((error: unknown) => console.error(String(error)))
  }

  const summary: Summary = {
    commit: git("rev-parse", "--short", "HEAD"),
    dirty: git("status", "--porcelain") !== "",
    at: new Date().toISOString(),
    scale,
    launches,
    metrics: { ...warm, ...cold },
  }
  const file = join(baselinesDir, `${id}.json`)
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`)
  console.log(
    [
      "",
      ...table(
        ["median", "min", "max", "metric"],
        Object.entries(summary.metrics).map(([metric, values]) => [
          shown(median(values)),
          shown(Math.min(...values)),
          shown(Math.max(...values)),
          metric,
        ]),
        { textLast: true },
      ),
      "",
      `Summary: ${file}`,
    ].join("\n"),
  )
}

const readSummary = (file: string) => {
  if (!existsSync(file)) throw new Error(`no summary at ${file}`)
  return Schema.decodeUnknownSync(Schema.fromJsonString(Summary))(readFileSync(file, "utf8"))
}

const label = (summary: Summary) =>
  `${summary.commit}${summary.dirty ? " (dirty)" : ""}, ${summary.at}, scale ${summary.scale}, ${summary.launches} launches`

export const compare = (fileA: string, fileB: string) => {
  const a = readSummary(fileA)
  const b = readSummary(fileB)
  const names = [...new Set([...Object.keys(a.metrics), ...Object.keys(b.metrics)])]
  const rows = names.map((metric) => {
    const before = a.metrics[metric] ?? []
    const after = b.metrics[metric] ?? []
    if (before.length === 0 || after.length === 0) {
      return [before.length === 0 ? "-" : shown(median(before)), after.length === 0 ? "-" : shown(median(after)), "", "", "", metric]
    }
    const from = median(before)
    const to = median(after)
    const apart =
      before.length > 1 &&
      after.length > 1 &&
      (Math.max(...before) < Math.min(...after) || Math.max(...after) < Math.min(...before))
    return [
      shown(from),
      shown(to),
      `${to >= from ? "+" : ""}${shown(to - from)}`,
      from === 0 ? "" : `${to >= from ? "+" : ""}${(((to - from) / from) * 100).toFixed(0)}%`,
      apart ? "*" : "",
      metric,
    ]
  })
  console.log(
    [
      `a: ${label(a)}`,
      `b: ${label(b)}`,
      ...(a.scale === b.scale ? [] : ["WARNING: the scales differ, so the numbers are not like for like"]),
      "",
      ...table(["a", "b", "change", "%", "", "metric"], rows, { textLast: true }),
      "",
      "Medians. * marks a change whose samples don't overlap, on metrics with several samples on both sides.",
    ].join("\n"),
  )
}
