import type { ResourceProcess, ResourceUsage } from "@glass/contracts/desktop"
import type { ProcessMetric } from "electron"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

type Metric = Pick<ProcessMetric, "pid" | "type" | "name" | "cpu">

type MemoryBytes = ReadonlyMap<ProcessMetric["pid"], number>

const processNames = ["Main", "Renderer", "Backend", "GPU", "Other"] as const

function processName(metric: Metric): ResourceProcess {
  if (metric.name === "Glass backend") return "Backend"

  if (metric.type === "Browser") return "Main"

  if (metric.type === "Tab") return "Renderer"

  if (metric.type === "GPU") return "GPU"

  return "Other"
}

export function summarizeResourceUsage(
  metrics: ReadonlyArray<Metric>,
  memory: MemoryBytes,
): ResourceUsage {
  const groups: Record<ResourceProcess, { cpuPercent: number; memoryBytes: number }> = {
    Main: { cpuPercent: 0, memoryBytes: 0 },
    Renderer: { cpuPercent: 0, memoryBytes: 0 },
    Backend: { cpuPercent: 0, memoryBytes: 0 },
    GPU: { cpuPercent: 0, memoryBytes: 0 },
    Other: { cpuPercent: 0, memoryBytes: 0 },
  }

  for (const metric of metrics) {
    const group = groups[processName(metric)]

    group.cpuPercent += metric.cpu.percentCPUUsage
    group.memoryBytes += memory.get(metric.pid) ?? 0
  }

  const processes = processNames.map((name) => ({ name, ...groups[name] }))

  return {
    cpuPercent: processes.reduce((sum, process) => sum + process.cpuPercent, 0),
    memoryBytes: processes.reduce((sum, process) => sum + process.memoryBytes, 0),
    processes,
  }
}

export const electronMemory = (
  metrics: ReadonlyArray<Pick<ProcessMetric, "pid" | "memory">>,
): MemoryBytes =>
  new Map(
    metrics.map(({ pid, memory }) => [pid, (memory.privateBytes ?? memory.workingSetSize) * 1024]),
  )

const RUSAGE_INFO_V0 = { flavor: 0, size: 96, physFootprintOffset: 72 }

const readRusage = `
ObjC.import("Foundation")
ObjC.bindFunction("proc_pid_rusage", ["int", ["int", "int", "void *"]])

function run(pids) {
  return JSON.stringify(pids.map(Number).flatMap((pid) => {
    const usage = $.NSMutableData.dataWithLength(${RUSAGE_INFO_V0.size})
    const failed = $.proc_pid_rusage(pid, ${RUSAGE_INFO_V0.flavor}, usage.mutableBytes)

    if (failed) return []

    const footprint = Ref("unsigned long long")
    usage.getBytesRange(footprint, $.NSMakeRange(${RUSAGE_INFO_V0.physFootprintOffset}, 8))

    return [[pid, Number(footprint[0])]]
  }))
}
`

const execFileAsync = promisify(execFile)

export const readFootprints = async (pids: ReadonlyArray<number>): Promise<MemoryBytes> => {
  const { stdout } = await execFileAsync("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    readRusage,
    ...pids.map(String),
  ])

  const footprints: ReadonlyArray<readonly [number, number]> = JSON.parse(stdout)

  return new Map(footprints)
}

export const readResourceUsage = async (metrics: ReadonlyArray<ProcessMetric>) =>
  summarizeResourceUsage(
    metrics,
    process.platform === "darwin"
      ? await readFootprints(metrics.map(({ pid }) => pid))
      : electronMemory(metrics),
  )
