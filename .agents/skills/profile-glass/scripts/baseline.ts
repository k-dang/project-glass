import { Schema } from "effect"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { Cdp, cdpJson } from "../../verify-glass/scripts/cdp.ts"
import { Metrics, rendererMemory, startSampler } from "./memory.ts"
import { listenerPid } from "../../verify-glass/scripts/processes.ts"
import { stamped } from "../../verify-glass/scripts/run.ts"
import { MiB, percent, shown, table } from "./table.ts"
import { readWindow, spansSize } from "./trace.ts"
import { judge, median, spread, THRESHOLDS } from "./verdict.ts"

const root = join(import.meta.dirname, "..", "..", "..", "..")
const helper = join(import.meta.dirname, "../../verify-glass/scripts/glass-verify.ts")
const RENDERER_URL = "glass://app/index.html"

export const DEFAULT_SCALE = "threads=500,turns=40,files=150,heavy=2"
const SETTLE_MS = 2000
const QUIET_MS = 2000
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
    let bytes = 0
    for (const stream of summary.streams) {
      if (stream.estimatedLaterJson === undefined) return {}
      bytes += stream.estimatedLaterJson.totalBytes
    }
    return { estimatedLaterJsonKiB: bytes / 1024 }
  }
}

const memory: Measurement = () => async ({ page, cdpPort }) => {
  await page.send("HeapProfiler.collectGarbage", Schema.Struct({}))
  const sampler = await startSampler(page, listenerPid(cdpPort))
  try {
    const sample = await sampler.sample(1)
    return {
      heapMiB: sample.renderer.heap.usedSize / MiB,
      domNodes: sample.renderer.dom.nodes,
      ...rendererMemory(sample),
    }
  } finally {
    sampler.close()
  }
}

const mainThreadMs = async (page: Cdp) => {
  await page.send("Performance.enable", Schema.Struct({}))
  const { metrics } = await page.send("Performance.getMetrics", Metrics)
  return metrics.find(({ name }) => name === "TaskDuration")!.value * 1000
}

const MEASUREMENTS: ReadonlyArray<Measurement> = [spans, memory]

// Startup's spans depend on which background refreshes land in its window, so it measures memory only.
const STARTUP_MEASUREMENTS: ReadonlyArray<Measurement> = [memory]

interface Step {
  readonly selector: string
  readonly text?: string
  readonly ready: string
}

/** Each step clicks, then waits for `ready`; only the last of `steps` is measured, and `reset` puts back what Glass remembers. */
interface Workload {
  readonly name: string
  readonly steps: ReadonlyArray<Step>
  readonly reset?: ReadonlyArray<Step>
}

const someWith = (selector: string, text: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].some((element) => element.textContent.includes(${JSON.stringify(text)}))`

const rail = (area: string) => `nav a[aria-label="${area}"]`

const THREAD_LINK = 'nav[aria-label="Threads list"] a[href*="#/threads/"]'
const WIDE_PR = "Wide change across"

// Threads stay mounted when hidden, so only the shown one's transcript counts.
const openHeavy = (thread: number): Step => ({
  selector: `a[aria-label="heavy/transcript-${thread}"]`,
  ready: someWith(
    'section[aria-label="Transcript"]:not([inert] *)',
    `heavy/transcript-${thread}, step`,
  ),
})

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
  { name: "open-heavy-thread", steps: [toThreads, openHeavy(1)] },
  { name: "switch-thread", steps: [toThreads, openHeavy(1), openHeavy(2), openHeavy(1)] },
  {
    name: "pr-changes",
    steps: [
      { selector: rail("Reviews"), ready: someWith('[role="tab"]', "Needs review") },
      {
        selector: '[role="tab"]',
        text: "Needs review",
        ready: someWith("li button", WIDE_PR),
      },
      { selector: "li button", text: WIDE_PR, ready: someWith('[role="tab"]', "Changes") },
      {
        selector: '[role="tab"]',
        text: "Changes",
        ready: `[...document.querySelectorAll("diffs-container")].some((diffs) => diffs.shadowRoot?.textContent.includes("// changed"))`,
      },
    ],
    reset: [
      {
        selector: '[role="tab"]',
        text: "Overview",
        ready: someWith('[role="tab"][aria-selected="true"]', "Overview"),
      },
      { selector: 'button[aria-label="Back to PRs"]', ready: someWith("li button", WIDE_PR) },
    ],
  },
]

// Resolves once the renderer has gone `quietMs` without a long task.
const quietScript = (quietMs: number) => `new Promise((resolve) => {
  const started = performance.now()
  let last = started
  const observer = new PerformanceObserver(() => {
    last = performance.now()
  })
  observer.observe({ type: "longtask" })
  const check = () => {
    if (performance.now() - last < ${quietMs}) return setTimeout(check, 100)
    observer.disconnect()
    resolve(performance.now() - started)
  }
  check()
})`

// Checks `ready` once a frame, then resolves after the frame that shows it has painted.
const whenReady = (ready: string) => `new Promise((resolve) => {
  const check = () => {
    if (!(${ready})) return requestAnimationFrame(check)
    requestAnimationFrame(() => setTimeout(() => resolve(performance.now())))
  }
  check()
})`

const stepScript = ({ selector, text = "", ready }: Step, measured: boolean) => `(async () => {
  const find = () => [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) =>
    element.textContent.includes(${JSON.stringify(text)}),
  )
  let target = find()
  if (target === undefined) {
    // The Threads list renders only the rows near its scroll position, and opening a Thread can scroll it.
    document.querySelector('nav[aria-label="Threads list"]')?.parentElement.scrollTo({ top: 0 })
    for (let frame = 0; frame < 60 && target === undefined; frame++) {
      await new Promise(requestAnimationFrame)
      target = find()
    }
  }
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
    content,
  }))
})()`

const StartupTimes = Schema.Struct({ origin: Schema.Number, content: Schema.Number })

const runStep = (page: Cdp, step: Step, measured: boolean) =>
  page.evaluate(stepScript(step, measured), Schema.Number, READY_TIMEOUT_MS)

const measure = async (
  spansFile: string,
  measurements: ReadonlyArray<Measurement>,
  action: () => Promise<{ readonly window: GlassWindow; readonly timing: Numbers }>,
) => {
  const finishers = measurements.map((measurement) => measurement(spansFile))
  const { window, timing } = await action()
  if (finishers.length > 0) await sleep(SETTLE_MS)
  const numbers = [timing]
  for (const finish of finishers) numbers.push(await finish(window))
  return { window, numbers: Object.assign({}, ...numbers) as Numbers }
}

const warmUp = async (window: GlassWindow, { name, steps, reset = [] }: Workload) => {
  try {
    for (const step of [...steps, ...reset]) await runStep(window.page, step, false)
  } catch (error) {
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

const runWorkload = async (
  window: GlassWindow,
  spansFile: string,
  measurements: ReadonlyArray<Measurement>,
  { name, steps, reset = [] }: Workload,
) => {
  const setup = steps.slice(0, -1)
  const last = steps.at(-1)!
  try {
    for (const step of setup) await runStep(window.page, step, false)
    // A view can keep rendering after its marker shows, and that work must not count toward the next click.
    if (setup.length > 0)
      await window.page.evaluate(quietScript(500), Schema.Number, READY_TIMEOUT_MS)
    // Read before the click and after the settle, so work that follows the first frame counts too.
    const before = await mainThreadMs(window.page)
    const busy: Measurement = () => async ({ page }) => ({
      mainThreadMs: (await mainThreadMs(page)) - before,
    })
    const { numbers } = await measure(spansFile, [busy, ...measurements], async () => ({
      window,
      timing: { readyMs: await runStep(window.page, last, true) },
    }))
    for (const step of reset) await runStep(window.page, step, false)
    return numbers
  } catch (error) {
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

const RunFile = Schema.fromJsonString(Schema.Struct({ cdpPort: Schema.Int, launchedAt: Schema.Number }))

const readRun = (runDir: string) => {
  try {
    return Schema.decodeUnknownSync(RunFile)(
      readFileSync(join(runDir, "state", "run.json"), "utf8"),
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

const runHelper = (checkout: string, args: ReadonlyArray<string>, log: string) =>
  new Promise<void>((resolve, reject) => {
    const out = openSync(log, "a")
    const child = spawn(process.execPath, [helper, ...args], {
      cwd: checkout,
      env: { ...process.env, VERIFY_GLASS_CHECKOUT: checkout },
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
const startup = async (runDir: string, spansFile: string, fresh: boolean, start: () => Promise<void>) => {
  const previous = readRun(runDir)?.launchedAt ?? 0
  let failure: unknown
  const commandStart = performance.now()
  const starting = start().then(() => performance.now() - commandStart).catch((error: unknown) => {
    failure = error
  })
  const measured = await measure(spansFile, fresh ? [] : STARTUP_MEASUREMENTS, async () => {
    for (;;) {
      if (failure !== undefined) throw failure
      const run = readRun(runDir)
      const page = run !== undefined && run.launchedAt > previous ? await openWindow(run.cdpPort) : undefined
      if (page !== undefined) {
        const times = await startupTimes(page)
        return {
          window: { page, cdpPort: run!.cdpPort },
          timing: {
            windowMs: times.origin - run!.launchedAt,
            contentMs: times.origin + times.content - run!.launchedAt,
          },
        }
      }
      await sleep(20)
    }
  })
  const commandMs = await starting
  if (commandMs === undefined) throw failure
  // The fresh window can render the marker while hidden, before Chromium records a paint.
  const paint = await measured.window.page.evaluate(
    'performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null',
    Schema.NullOr(Schema.Number),
    READY_TIMEOUT_MS,
  )
  const numbers: Numbers = {
    ...measured.numbers,
    ...(paint === null ? {} : { firstPaintMs: measured.numbers.windowMs! + paint }),
  }
  return { window: measured.window, numbers, commandMs }
}

const Base = {
  commit: Schema.String,
  dirty: Schema.Boolean,
  at: Schema.String,
  scale: Schema.String,
  metrics: Schema.Record(Schema.String, Schema.Array(Schema.Number)),
}

const FirstLaunch = Schema.Struct({
  build: Schema.Boolean,
  commandMs: Schema.Number,
  windowMs: Schema.Number,
  firstPaintMs: Schema.optional(Schema.Number),
  contentMs: Schema.Number,
})

const BuiltSummary = Schema.Struct({
  ...Base,
  launcher: Schema.optional(Schema.Literal("built")),
  launches: Schema.Int,
  repeats: Schema.Int,
  firstLaunch: Schema.optional(FirstLaunch),
})

export const DevSample = Schema.Struct({
  round: Schema.Int,
  transition: Schema.Literals(["cold", "reset", "warm", "switch", "return"]),
  scenario: Schema.Literals(["everyday", "permission"]),
  cache: Schema.Struct({ devBuilds: Schema.Boolean, snapshot: Schema.Boolean }),
  readyMs: Schema.Number,
  settledMs: Schema.Number,
  phases: Schema.Record(Schema.String, Schema.Number),
})

const DevSummary = Schema.Struct({
  ...Base,
  launcher: Schema.Literal("dev"),
  rounds: Schema.Int,
  platform: Schema.String,
  samples: Schema.Array(DevSample),
})

const Summary = Schema.Union([BuiltSummary, DevSummary])

export type Summary = typeof Summary.Type

export const git = (checkout: string, ...args: Array<string>) =>
  spawnSync("git", args, { cwd: checkout, encoding: "utf8" }).stdout.trim()

export const round = (value: number) => Math.round(value * 10) / 10

const scaleEntries = (spec: string) =>
  spec
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => [entry.split("=")[0]!.trim(), entry] as const)

const withDefaults = (given: string | undefined) => {
  const merged = new Map([...scaleEntries(DEFAULT_SCALE), ...scaleEntries(given ?? "")])
  for (const [key, least] of [["threads", 1], ["files", 1], ["heavy", 2]] as const) {
    if (Number(merged.get(key)?.split("=")[1]) < least) throw new Error(`--scale needs ${key} of at least ${least} for the workloads`)
  }
  return [...merged.values()].join(",")
}

export const openBaseline = async (options: {
  readonly checkout: string
  readonly id: string
  readonly scale: string
  readonly repeats: number
  readonly noBuild: boolean
  readonly traceSpans: boolean
}) => {
  const { checkout, id, scale, repeats, noBuild } = options
  const measurements = options.traceSpans ? MEASUREMENTS : [memory]
  const runDir = join(checkout, ".verify", id)
  const spansFile = join(runDir, "evidence", "spans.jsonl")
  const log = join(runDir, "baseline.log")
  const helper = (...args: Array<string>) => runHelper(checkout, [...args, "--run", id], log)
  mkdirSync(runDir, { recursive: true })

  const metrics: Record<string, Array<number>> = {}
  let launches = 0
  const add = (prefix: string, numbers: Numbers) => {
    for (const [key, value] of Object.entries(numbers)) (metrics[`${prefix}${key}`] ??= []).push(round(value))
  }

  const settleAndWarmUp = async (window: GlassWindow) => {
    await window.page.evaluate(quietScript(QUIET_MS), Schema.Number, READY_TIMEOUT_MS)
    // A view's first visits in a renderer load its code and data and run slower, so unmeasured rounds go first.
    for (const workload of WORKLOADS) await warmUp(window, workload)
    // The last one measures and drops its numbers, so every kept round follows the same settles and garbage collections.
    for (const workload of WORKLOADS) await runWorkload(window, spansFile, measurements, workload)
  }

  // The fresh profile and demo preparation would skew the same-home relaunch distribution.
  const launchFresh = async (): Promise<typeof FirstLaunch.Type> => {
    const { window, numbers, commandMs } = await startup(runDir, spansFile, true, () =>
      helper("launch", "--demo", "--scale", scale, ...(noBuild ? ["--no-build"] : [])),
    )
    try {
      const first = {
        build: !noBuild,
        commandMs: round(commandMs),
        windowMs: round(numbers.windowMs!),
        ...(numbers.firstPaintMs === undefined ? {} : { firstPaintMs: round(numbers.firstPaintMs) }),
        contentMs: round(numbers.contentMs!),
      }
      console.log(firstLaunchLine(first))
      await helper("seeded")
      await settleAndWarmUp(window)
      return first
    } finally {
      window.page.close()
    }
  }

  const close = () => helper("stop").catch((error: unknown) => console.error(String(error)))

  const firstLaunch = await launchFresh().catch(async (error: unknown) => {
    await close()
    throw error
  })

  return {
    measureLaunch: async () => {
      const { window, numbers } = await startup(runDir, spansFile, false, () => helper("relaunch"))
      try {
        add("startup.", numbers)
        await settleAndWarmUp(window)
        for (let round = 0; round < repeats; round++) {
          for (const workload of WORKLOADS) add(`${workload.name}.`, await runWorkload(window, spansFile, measurements, workload))
        }
      } finally {
        window.page.close()
      }
      launches++
    },
    quit: () => helper("quit"),
    close,
    summary: () => summarize(checkout, { launcher: "built", scale, launches, repeats, firstLaunch, metrics }),
  }
}

export const baseline = async (options: {
  readonly scale: string | undefined
  readonly launches: number
  readonly repeats: number
  readonly noBuild: boolean
  readonly out: string | undefined
}) => {
  const { launches, repeats, noBuild } = options
  const scale = withDefaults(options.scale)
  const id = options.out ?? stamped("baseline")

  console.log(
    `Baseline ${id} at scale ${scale}: one fresh launch, relaunch count ${launches}, workload rounds per relaunch ${repeats}; log in ${join(root, ".verify", id, "baseline.log")}`,
  )
  const run = await openBaseline({ checkout: root, id, scale, repeats, noBuild, traceSpans: true })
  try {
    for (let launch = 1; launch <= launches; launch++) {
      await run.measureLaunch()
      console.log(`Relaunch ${launch} of ${launches} measured`)
    }
  } finally {
    await run.close()
  }

  saveBaseline(id, run.summary())
}

type Stamp = "commit" | "dirty" | "at"

type Measured = Omit<typeof BuiltSummary.Type, Stamp> | Omit<typeof DevSummary.Type, Stamp>

export const summarize = (checkout: string, measured: Measured): Summary => ({
  commit: git(checkout, "rev-parse", "HEAD"),
  dirty: git(checkout, "status", "--porcelain") !== "",
  at: new Date().toISOString(),
  ...measured,
})

export const saveBaseline = (id: string, summary: Summary) => {
  const dir = join(root, ".verify", "baselines")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.json`)
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`)
  console.log(["", ...metricsTable(summary.metrics), `Summary: ${file}`].join("\n"))
}

const metricsTable = (metrics: Readonly<Record<string, ReadonlyArray<number>>>) => [
  ...table(
    ["median", "spread", "n", "metric"],
    Object.entries(metrics).map(([metric, values]) => [
      shown(median(values)),
      percent(spread(values)),
      String(values.length),
      metric,
    ]),
    { textLast: true },
  ),
  "",
  "spread: the middle half of the samples as a share of the median.",
  ...(Object.entries(metrics).some(([metric, values]) => /Ms$/.test(metric) && spread(values) > THRESHOLDS.noisySpread)
    ? [`WARNING: some timings spread over ${percent(THRESHOLDS.noisySpread)}; the machine was likely busy, so rerun when it's quiet.`]
    : []),
]

const readSummary = (file: string) => {
  if (!existsSync(file)) throw new Error(`no summary at ${file}`)
  return Schema.decodeUnknownSync(Schema.fromJsonString(Summary))(readFileSync(file, "utf8"))
}

const firstLaunchLine = (first: typeof FirstLaunch.Type) =>
  `Fresh launch ${first.build ? "including any rebuild" : "without build"} took ${shown(first.commandMs)} ms through command exit. From Electron spawn, window ${shown(first.windowMs)} ms, first paint ${first.firstPaintMs === undefined ? "unavailable" : shown(first.firstPaintMs) + " ms"}, Dashboard content ${shown(first.contentMs)} ms.`

const label = (summary: Summary) =>
  `${summary.commit.slice(0, 10)}${summary.dirty ? " (dirty)" : ""}, ${summary.at}, scale ${summary.scale}, ${
    summary.launcher === "dev"
      ? `dev launcher, ${summary.rounds} rounds`
      : `${summary.launches} launches, ${summary.repeats} repeats`
  }`

const MARKS = { improved: "*", regressed: "*", neutral: "", noisy: "noisy", few: "few" } as const

export const comparison = (a: Summary, b: Summary) => {
  const names = [...new Set([...Object.keys(a.metrics), ...Object.keys(b.metrics)])]
  const rows = names.map((metric) => {
    const before = a.metrics[metric] ?? []
    const after = b.metrics[metric] ?? []
    const mark = MARKS[judge(before, after)]
    if (before.length === 0 || after.length === 0) {
      return [before.length === 0 ? "-" : shown(median(before)), after.length === 0 ? "-" : shown(median(after)), "", "", "", "", mark, metric]
    }
    const from = median(before)
    const to = median(after)
    return [
      shown(from),
      shown(to),
      `${to >= from ? "+" : ""}${shown(to - from)}`,
      from === 0 ? "" : `${to >= from ? "+" : ""}${(((to - from) / from) * 100).toFixed(0)}%`,
      percent(spread(before)),
      percent(spread(after)),
      mark,
      metric,
    ]
  })
  return [
    `a: ${label(a)}`,
    `b: ${label(b)}`,
    ...(a.launcher !== "dev" && a.firstLaunch ? [`a: ${firstLaunchLine(a.firstLaunch)}`] : []),
    ...(b.launcher !== "dev" && b.firstLaunch ? [`b: ${firstLaunchLine(b.firstLaunch)}`] : []),
    ...(a.scale === b.scale ? [] : ["WARNING: the scales differ, so the numbers are not like for like"]),
    ...((a.launcher === "dev") === (b.launcher === "dev") ? [] : ["WARNING: one summary is the dev launcher's and the other the built app's, so the numbers are not like for like"]),
    "",
    ...table(["a", "b", "change", "%", "spread a", "spread b", "", "metric"], rows, { textLast: true }),
    "",
    `Medians. spread is the middle half of a side's samples as a share of its median; a wide one means a noisy machine.`,
    `* marks a change of at least ${percent(THRESHOLDS.minChange)} where the middle halves of a's and b's samples don't overlap;`,
    `noisy marks a metric whose spread is over ${percent(THRESHOLDS.noisySpread)} on either side, too wide to judge;`,
    `few marks one with under ${THRESHOLDS.minSamples} samples on either side, too few to judge.`,
  ]
}

export const compare = (fileA: string, fileB: string) =>
  console.log(comparison(readSummary(fileA), readSummary(fileB)).join("\n"))
