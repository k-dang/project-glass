import { Option, Predicate, Schema } from "effect"
import { spawnSync } from "node:child_process"
import type { Cdp } from "./cdp.ts"
import { table } from "./table.ts"

const HeapUsage = Schema.Struct({
  usedSize: Schema.Number,
  totalSize: Schema.Number,
  embedderHeapUsedSize: Schema.Number,
  backingStorageSize: Schema.Number,
})

type HeapUsage = typeof HeapUsage.Type

const Metric = Schema.Struct({ name: Schema.String, value: Schema.Number })

export const Metrics = Schema.Struct({ metrics: Schema.Array(Metric) })

const DomCounters = Schema.Struct({
  documents: Schema.Number,
  nodes: Schema.Number,
  jsEventListeners: Schema.Number,
})

const AttachedToTarget = Schema.Struct({
  sessionId: Schema.String,
  targetInfo: Schema.Struct({
    targetId: Schema.String,
    type: Schema.String,
    url: Schema.String,
  }),
})

const DetachedFromTarget = Schema.Struct({ sessionId: Schema.String })

const Empty = Schema.Struct({})

const ALWAYS_GROWING_COUNTERS = new Set([
  "LayoutCount",
  "RecalcStyleCount",
  "LayoutDuration",
  "RecalcStyleDuration",
  "ScriptDuration",
  "TaskDuration",
  "DevToolsCommandDuration",
  "V8CompileDuration",
])

type ProcessRole = "main" | "renderer" | "gpu" | "backend" | "utility" | "child" | "other"

const KiB = 1024

const MiB = 1024 * KiB

interface ProcessMemory {
  readonly rssBytes: number | null
  readonly commitBytes: number | null
}

interface ProcessRow extends ProcessMemory {
  readonly pid: number
  readonly role: ProcessRole
}

interface WorkerSample {
  readonly type: string
  readonly url: string
  readonly heap: HeapUsage
}

export interface MemorySample {
  readonly at: string
  readonly seq: number
  readonly label: string | undefined
  readonly renderer: {
    readonly heap: HeapUsage
    readonly metrics: Readonly<Record<string, number>>
    readonly sincePrevious: Readonly<Record<string, number>>
    readonly dom: typeof DomCounters.Type
  }
  readonly workers: ReadonlyArray<WorkerSample>
  readonly processes: ReadonlyArray<ProcessRow>
  readonly totals: Readonly<Record<ProcessRole | "all", ProcessMemory>>
}

interface RawProcess extends ProcessMemory {
  readonly pid: number
  readonly ppid: number
  readonly command: string
}

const isWindows = process.platform === "win32"

const counterBytes = (value: Schema.Json | undefined, unit: number) => {
  if (!Predicate.isNumber(value) || value < 0 || !Number.isSafeInteger(value * unit)) return null

  return value * unit
}

const readWindowsProcesses = (): ReadonlyArray<RawProcess> => {
  const script =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,PageFileUsage,CommandLine | ConvertTo-Json -Compress"

  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  })

  if (result.status !== 0 || !result.stdout) return []
  const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(result.stdout)

  if (Option.isNone(parsed)) return []

  const entries = Array.isArray(parsed.value) ? parsed.value : [parsed.value]

  const decode = Schema.decodeUnknownOption(
    Schema.Struct({
      ProcessId: Schema.Int,
      ParentProcessId: Schema.Int,
      WorkingSetSize: Schema.optional(Schema.Json),
      PageFileUsage: Schema.optional(Schema.Json),
      CommandLine: Schema.optional(Schema.Json),
    }),
  )

  return entries.flatMap((entry) => {
    const decoded = decode(entry)

    if (Option.isNone(decoded)) return []

    const process = decoded.value

    return [
      {
        pid: process.ProcessId,
        ppid: process.ParentProcessId,
        rssBytes: counterBytes(process.WorkingSetSize, 1),
        commitBytes: counterBytes(process.PageFileUsage, KiB),
        command: Predicate.isString(process.CommandLine) ? process.CommandLine : "",
      },
    ]
  })
}

const readPosixProcesses = (): ReadonlyArray<RawProcess> => {
  const result = spawnSync("ps", ["-axww", "-o", "pid=,ppid=,rss=,command="], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })

  if (result.status !== 0) return []

  return result.stdout.split("\n").flatMap((line) => {
    const [, pid, ppid, rss, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? []

    return command === undefined
      ? []
      : [
          {
            pid: Number(pid),
            ppid: Number(ppid),
            rssBytes: counterBytes(Number(rss), KiB),
            commitBytes: null,
            command,
          },
        ]
  })
}

const readProcesses = () => (isWindows ? readWindowsProcesses() : readPosixProcesses())

const roleOf = (process: RawProcess, parentRole: ProcessRole): ProcessRole => {
  const type = /--type=([a-z-]+)/.exec(process.command)?.[1]

  switch (type) {
    case "renderer":
      return "renderer"
    case "gpu-process":
      return "gpu"
    case "utility":
      return /node\.mojom\.NodeService/.test(process.command) ? "backend" : "utility"
    case undefined:
      return parentRole === "main" ? "other" : "child"
    default:
      return "other"
  }
}

const processTree = (rootPid: number | undefined): ReadonlyArray<ProcessRow> => {
  if (rootPid === undefined) return []
  const processes = readProcesses()
  const byPid = new Map(processes.map((process) => [process.pid, process]))
  const children = new Map<number, Array<RawProcess>>()

  for (const process of processes) {
    const siblings = children.get(process.ppid) ?? []
    siblings.push(process)
    children.set(process.ppid, siblings)
  }

  if (!byPid.has(rootPid)) return []

  const rows: Array<ProcessRow> = []
  const seen = new Set<number>()
  const queue: Array<{ pid: number; role: ProcessRole }> = [{ pid: rootPid, role: "main" }]

  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next.pid)) continue
    seen.add(next.pid)
    const process = byPid.get(next.pid)

    if (process === undefined) continue
    rows.push({ ...next, rssBytes: process.rssBytes, commitBytes: process.commitBytes })

    for (const child of children.get(next.pid) ?? []) {
      queue.push({ pid: child.pid, role: roleOf(child, next.role) })
    }
  }

  return rows
}

const totalMemory = (rows: ReadonlyArray<ProcessRow>): ProcessMemory => {
  const sum = (counter: keyof ProcessMemory) => {
    if (rows.length === 0) return null

    let total = 0

    for (const row of rows) {
      const bytes = row[counter]

      if (bytes === null) return null
      total += bytes
    }

    return total
  }

  return { rssBytes: sum("rssBytes"), commitBytes: sum("commitBytes") }
}

const totalsOf = (processes: ReadonlyArray<ProcessRow>): MemorySample["totals"] => {
  const forRole = (role: ProcessRole) => totalMemory(processes.filter((row) => row.role === role))

  return {
    main: forRole("main"),
    renderer: forRole("renderer"),
    gpu: forRole("gpu"),
    backend: forRole("backend"),
    utility: forRole("utility"),
    child: forRole("child"),
    other: forRole("other"),
    all: totalMemory(processes),
  }
}

export const rendererMemory = ({ totals }: MemorySample) => {
  const { rssBytes, commitBytes } = totals.renderer

  const metrics: Record<string, number> = {}

  if (rssBytes !== null) metrics["rendererRssMiB"] = rssBytes / MiB

  if (commitBytes !== null) metrics["rendererCommitMiB"] = commitBytes / MiB

  return metrics
}

export interface Sampler {
  readonly sample: (seq: number, label?: string) => Promise<MemorySample>
  readonly close: () => void
}

export const startSampler = async (page: Cdp, rootPid: number | undefined): Promise<Sampler> => {
  const sessions = new Map<string, { type: string; url: string }>()
  const decodeAttached = Schema.decodeUnknownOption(AttachedToTarget)
  const decodeDetached = Schema.decodeUnknownOption(DetachedFromTarget)

  const stopAttach = page.on("Target.attachedToTarget", (params) => {
    const attached = decodeAttached(params)

    if (Option.isSome(attached)) {
      const { sessionId, targetInfo } = attached.value
      sessions.set(sessionId, { type: targetInfo.type, url: targetInfo.url })
    }
  })

  const stopDetach = page.on("Target.detachedFromTarget", (params) => {
    const detached = decodeDetached(params)

    if (Option.isSome(detached)) sessions.delete(detached.value.sessionId)
  })

  await page.send("Performance.enable", Empty)
  await page.send("Target.setAutoAttach", Empty, {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  })

  let previous = new Map<string, number>()

  const sample = async (seq: number, label?: string): Promise<MemorySample> => {
    const [heap, metrics, dom] = await Promise.all([
      page.send("Runtime.getHeapUsage", HeapUsage),
      page.send("Performance.getMetrics", Metrics),
      page.send("Memory.getDOMCounters", DomCounters).catch(() => undefined),
    ])

    const values: Record<string, number> = {}

    for (const metric of metrics.metrics) values[metric.name] = metric.value

    const sincePrevious: Record<string, number> = {}

    for (const [name, value] of Object.entries(values)) {
      if (!ALWAYS_GROWING_COUNTERS.has(name)) continue
      const before = previous.get(name)

      if (before !== undefined) sincePrevious[name] = Math.max(0, value - before)
    }

    previous = new Map(Object.entries(values))

    const workers = (
      await Promise.all(
        [...sessions].map(async ([sessionId, target]) => {
          try {
            return {
              ...target,
              heap: await page.send("Runtime.getHeapUsage", HeapUsage, {}, sessionId),
            }
          } catch {
            return undefined
          }
        }),
      )
    ).filter((worker) => worker !== undefined)

    const processes = processTree(rootPid)

    return {
      at: new Date().toISOString(),
      seq,
      label,
      renderer: {
        heap,
        metrics: values,
        sincePrevious,
        dom: dom ?? {
          documents: values["Documents"] ?? 0,
          nodes: values["Nodes"] ?? 0,
          jsEventListeners: values["JSEventListeners"] ?? 0,
        },
      },
      workers,
      processes,
      totals: totalsOf(processes),
    }
  }

  return {
    sample,
    close: () => {
      stopAttach()
      stopDetach()
    },
  }
}

const mib = (bytes: number | null) => (bytes === null ? "-" : `${(bytes / MiB).toFixed(1)} MiB`)

export const formatSummary = (
  samples: ReadonlyArray<MemorySample>,
  file: string,
  elapsed: number,
) => {
  const [first] = samples
  const last = samples.at(-1)

  if (first === undefined || last === undefined) return "no samples"

  const series: Array<{
    label: string
    values: Array<number | null>
    format: (value: number) => string
  }> = [
    {
      label: "renderer heap used",
      values: samples.map((s) => s.renderer.heap.usedSize),
      format: mib,
    },
    {
      label: "renderer heap total",
      values: samples.map((s) => s.renderer.heap.totalSize),
      format: mib,
    },
    {
      label: "renderer backing storage",
      values: samples.map((s) => s.renderer.heap.backingStorageSize),
      format: mib,
    },
    { label: "DOM nodes", values: samples.map((s) => s.renderer.dom.nodes), format: String },
    {
      label: "event listeners",
      values: samples.map((s) => s.renderer.dom.jsEventListeners),
      format: String,
    },
    {
      label: `worker heaps (${last.workers.length})`,
      values: samples.map((s) => s.workers.reduce((sum, worker) => sum + worker.heap.usedSize, 0)),
      format: mib,
    },
    { label: "main RSS", values: samples.map((s) => s.totals.main.rssBytes), format: mib },
    { label: "renderer RSS", values: samples.map((s) => s.totals.renderer.rssBytes), format: mib },
    { label: "backend RSS", values: samples.map((s) => s.totals.backend.rssBytes), format: mib },
    { label: "GPU RSS", values: samples.map((s) => s.totals.gpu.rssBytes), format: mib },
    {
      label: "agent children RSS",
      values: samples.map((s) => s.totals.child.rssBytes),
      format: mib,
    },
    { label: "total RSS", values: samples.map((s) => s.totals.all.rssBytes), format: mib },
    {
      label: "renderer commit",
      values: samples.map((s) => s.totals.renderer.commitBytes),
      format: mib,
    },
    { label: "total commit", values: samples.map((s) => s.totals.all.commitBytes), format: mib },
  ]

  const rows = series.flatMap(({ label, values, format }) => {
    const known = values.filter((value) => value !== null)

    if (known.length === 0) return []

    const start = values[0] ?? null
    const end = values.at(-1) ?? null
    const delta = start === null || end === null ? null : end - start

    return [
      [
        label,
        start === null ? "-" : format(start),
        end === null ? "-" : format(end),
        delta === null ? "-" : `${delta >= 0 ? "+" : ""}${format(delta)}`,
        format(Math.max(...known)),
      ],
    ]
  })

  const layout = samples.map((s) => s.renderer.sincePrevious)

  const layoutTotals = {
    layouts: layout.reduce((sum, delta) => sum + (delta["LayoutCount"] ?? 0), 0),
    styleRecalcs: layout.reduce((sum, delta) => sum + (delta["RecalcStyleCount"] ?? 0), 0),
    scriptMs: Math.round(
      layout.reduce((sum, delta) => sum + (delta["ScriptDuration"] ?? 0), 0) * 1000,
    ),
  }

  return [
    `memory: ${samples.length} samples over ${(elapsed / 1000).toFixed(1)}s → ${file}`,
    "",
    ...table(["", "first", "last", "delta", "peak"], rows),
    "",
    `work: ${layoutTotals.layouts} layouts, ${layoutTotals.styleRecalcs} style recalcs, ${layoutTotals.scriptMs}ms of script`,
    `window: ${first.at} → ${last.at}`,
  ].join("\n")
}

export const formatAreas = (
  samples: ReadonlyArray<MemorySample>,
  file: string,
  elapsed: number,
) => {
  const lastByLabel = new Map<string, MemorySample>()

  for (const sample of samples) {
    if (sample.label !== undefined) lastByLabel.set(sample.label, sample)
  }

  if (lastByLabel.size === 0) return "no areas sampled"

  const areas = [...lastByLabel]

  const showCommit = areas.some(
    ([, sample]) =>
      sample.totals.renderer.commitBytes !== null || sample.totals.all.commitBytes !== null,
  )

  const rows = areas.map(([label, { totals, renderer, workers }]) => [
    label,
    mib(renderer.heap.usedSize),
    mib(workers.reduce((sum, worker) => sum + worker.heap.usedSize, 0)),
    String(renderer.dom.nodes),
    mib(totals.renderer.rssBytes),
    mib(totals.all.rssBytes),
    ...(showCommit ? [mib(totals.renderer.commitBytes), mib(totals.all.commitBytes)] : []),
  ])

  const header = ["area", "heap", "workers", "nodes", "renderer RSS", "total RSS"]

  if (showCommit) header.push("renderer commit", "total commit")

  return [
    `areas: ${rows.length} over ${(elapsed / 1000).toFixed(1)}s → ${file}`,
    "",
    ...table(header, rows),
  ].join("\n")
}
