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
const QUIET_MS = 2000
const MIN_CHANGE = 0.1
const NOISY = 0.15
const MIN_SAMPLES = 3
const WARM_UP_ROUNDS = 2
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

// Resolves once the renderer has gone QUIET_MS without a long task.
const quietScript = `new Promise((resolve) => {
  const started = performance.now()
  let last = started
  new PerformanceObserver(() => {
    last = performance.now()
  }).observe({ type: "longtask" })
  const check = () =>
    performance.now() - last >= ${QUIET_MS} ? resolve(performance.now() - started) : setTimeout(check, 100)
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

const runWorkload = async (window: GlassWindow, spansFile: string, { name, steps, reset = [] }: Workload) => {
  const setup = steps.slice(0, -1)
  const last = steps.at(-1)!
  try {
    for (const step of setup) await runStep(window.page, step, false)
    const { numbers } = await measure(spansFile, MEASUREMENTS, async () => ({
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
const startup = async (id: string, spansFile: string, fresh: boolean, start: () => Promise<void>) => {
  const previous = readRun(id)?.launchedAt ?? 0
  let failure: unknown
  const commandStart = performance.now()
  const starting = start().then(() => performance.now() - commandStart).catch((error: unknown) => {
    failure = error
  })
  const measured = await measure(spansFile, fresh ? [] : STARTUP_MEASUREMENTS, async () => {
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

type Summary = typeof Summary.Type

export const stamped = (prefix: string) =>
  `${prefix}-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`

const git = (...args: Array<string>) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim()

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

const quartiles = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b)
  const at = (fraction: number) => {
    const position = (sorted.length - 1) * fraction
    const below = sorted[Math.floor(position)]!
    return below + (sorted[Math.ceil(position)]! - below) * (position - Math.floor(position))
  }
  return [at(0.25), at(0.75)] as const
}

/** The middle half of the samples, as a share of their median. */
const spread = (values: ReadonlyArray<number>) => {
  const [low, high] = quartiles(values)
  const middle = median(values)
  return middle === 0 ? 0 : (high - low) / middle
}

const percent = (fraction: number) => `${(fraction * 100).toFixed(0)}%`

const shown = (value: number) => (Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1))

export const round = (value: number) => Math.round(value * 10) / 10

const scaleEntries = (spec: string) =>
  spec
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => [entry.split("=")[0]!.trim(), entry] as const)

const withDefaults = (given: string | undefined) => {
  const merged = new Map([...scaleEntries(DEFAULT_SCALE), ...scaleEntries(given ?? "")])
  for (const key of ["threads", "files"]) {
    if (/=\s*0*$/.test(merged.get(key) ?? "")) throw new Error(`--scale needs ${key} above 0 for the workloads`)
  }
  return [...merged.values()].join(",")
}

export const baseline = async (options: {
  readonly scale: string | undefined
  readonly launches: number
  readonly repeats: number
  readonly noBuild: boolean
  readonly out: string | undefined
}) => {
  const { launches, repeats } = options
  if (!Number.isInteger(launches) || launches < 1) throw new Error("--launches is a positive integer")
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats is a positive integer")
  const scale = withDefaults(options.scale)
  const id = options.out ?? stamped("baseline")
  const runDir = join(root, ".verify", id)
  const spansFile = join(runDir, "evidence", "spans.jsonl")
  const log = join(runDir, "baseline.log")
  mkdirSync(runDir, { recursive: true })

  let firstLaunch: typeof FirstLaunch.Type | undefined
  const metrics: Record<string, Array<number>> = {}
  const add = (prefix: string, numbers: Numbers) => {
    for (const [key, value] of Object.entries(numbers)) (metrics[`${prefix}${key}`] ??= []).push(round(value))
  }

  console.log(
    `Baseline ${id} at scale ${scale}: one fresh launch, relaunch count ${launches}, workload rounds per relaunch ${repeats}; log in ${log}`,
  )
  try {
    // The fresh profile and demo preparation would skew the same-home relaunch distribution.
    for (let launch = 0; launch <= launches; launch++) {
      const { window, numbers, commandMs } = await startup(id, spansFile, launch === 0, () =>
        runHelper(
          launch === 0
            ? ["launch", "--demo", "--scale", scale, "--run", id, ...(options.noBuild ? ["--no-build"] : [])]
            : ["relaunch", "--run", id],
          log,
        ),
      )
      try {
        if (launch === 0) {
          firstLaunch = {
            build: !options.noBuild,
            commandMs: round(commandMs),
            windowMs: round(numbers.windowMs!),
            ...(numbers.firstPaintMs === undefined ? {} : { firstPaintMs: round(numbers.firstPaintMs) }),
            contentMs: round(numbers.contentMs!),
          }
          console.log(firstLaunchLine(firstLaunch))
          await runHelper(["seeded", "--run", id], log)
        } else add("startup.", numbers)
        await window.page.evaluate(quietScript, Schema.Number, READY_TIMEOUT_MS)
        // A view's first visits in a renderer load its code and data and run slower, so unmeasured rounds go first.
        for (let round = 0; round < WARM_UP_ROUNDS; round++) {
          for (const workload of WORKLOADS) await warmUp(window, workload)
        }
        if (launch > 0) {
          for (let round = 0; round < repeats; round++) {
            for (const workload of WORKLOADS) add(`${workload.name}.`, await runWorkload(window, spansFile, workload))
          }
        }
      } finally {
        window.page.close()
      }
      console.log(`${launch === 0 ? "Fresh launch" : "Relaunch " + launch + " of " + launches} measured`)
    }
  } finally {
    await runHelper(["stop", "--run", id], log).catch((error: unknown) => console.error(String(error)))
  }

  saveSummary(id, { launcher: "built", scale, launches, repeats, ...(firstLaunch ? { firstLaunch } : {}), metrics })
}

type Stamp = "commit" | "dirty" | "at"

type Measured = Omit<typeof BuiltSummary.Type, Stamp> | Omit<typeof DevSummary.Type, Stamp>

export const saveSummary = (id: string, measured: Measured) => {
  const summary: Summary = {
    commit: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain") !== "",
    at: new Date().toISOString(),
    ...measured,
  }
  mkdirSync(baselinesDir, { recursive: true })
  const file = join(baselinesDir, `${id}.json`)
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
  ...(Object.entries(metrics).some(([metric, values]) => /Ms$/.test(metric) && spread(values) > NOISY)
    ? [`WARNING: some timings spread over ${percent(NOISY)}; the machine was likely busy, so rerun when it's quiet.`]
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

export const compare = (fileA: string, fileB: string) => {
  const a = readSummary(fileA)
  const b = readSummary(fileB)
  const names = [...new Set([...Object.keys(a.metrics), ...Object.keys(b.metrics)])]
  const rows = names.map((metric) => {
    const before = a.metrics[metric] ?? []
    const after = b.metrics[metric] ?? []
    if (before.length === 0 || after.length === 0) {
      return [before.length === 0 ? "-" : shown(median(before)), after.length === 0 ? "-" : shown(median(after)), "", "", "", "", "", metric]
    }
    const from = median(before)
    const to = median(after)
    const [fromLow, fromHigh] = quartiles(before)
    const [toLow, toHigh] = quartiles(after)
    const apart = fromHigh < toLow || toHigh < fromLow
    const few = before.length < MIN_SAMPLES || after.length < MIN_SAMPLES
    const noisy = spread(before) > NOISY || spread(after) > NOISY
    const changed = apart && Math.abs(to - from) >= MIN_CHANGE * Math.abs(from)
    return [
      shown(from),
      shown(to),
      `${to >= from ? "+" : ""}${shown(to - from)}`,
      from === 0 ? "" : `${to >= from ? "+" : ""}${(((to - from) / from) * 100).toFixed(0)}%`,
      percent(spread(before)),
      percent(spread(after)),
      few ? "few" : noisy ? "noisy" : changed ? "*" : "",
      metric,
    ]
  })
  console.log(
    [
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
      `* marks a change of at least ${percent(MIN_CHANGE)} where the middle halves of a's and b's samples don't overlap;`,
      `noisy marks a metric whose spread is over ${percent(NOISY)} on either side, too wide to judge;`,
      `few marks one with under ${MIN_SAMPLES} samples on either side, too few to judge.`,
    ].join("\n"),
  )
}
