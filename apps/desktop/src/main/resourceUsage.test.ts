import type { ProcessMetric } from "electron"
import { expect, it } from "vite-plus/test"
import { electronMemory, readFootprints, summarizeResourceUsage } from "./resourceUsage"

const MiB = 1024 ** 2

const metric = (pid: number, type: ProcessMetric["type"], cpu: number, name = "") => ({
  pid,
  type,
  name,
  cpu: { percentCPUUsage: cpu, idleWakeupsPerSecond: 0 },
})

it("totals all app processes without renormalizing CPU", () => {
  const usage = summarizeResourceUsage(
    [
      metric(1, "Browser", 1),
      metric(2, "Tab", 2),
      metric(3, "Tab", 3),
      metric(4, "Utility", 4, "Glass backend"),
      metric(5, "Utility", 5, "Network Service"),
      metric(6, "GPU", 6),
    ],
    new Map([1, 2, 3, 4, 5, 6].map((pid) => [pid, pid * MiB])),
  )

  expect(usage).toEqual({
    cpuPercent: 21,
    memoryBytes: 21 * MiB,
    processes: [
      { name: "Main", cpuPercent: 1, memoryBytes: MiB },
      { name: "Renderer", cpuPercent: 5, memoryBytes: 5 * MiB },
      { name: "Backend", cpuPercent: 4, memoryBytes: 4 * MiB },
      { name: "GPU", cpuPercent: 6, memoryBytes: 6 * MiB },
      { name: "Other", cpuPercent: 5, memoryBytes: 5 * MiB },
    ],
  })
})

it("keeps the CPU reading on Linux, where Electron reports no memory", () => {
  const usage = summarizeResourceUsage([metric(1, "Browser", 1)], electronMemory([{ pid: 1 }]))

  expect(usage).toMatchObject({ cpuPercent: 1, memoryBytes: null })
})

it("counts a process's private memory when Electron reports it", () => {
  const memory = electronMemory([
    { pid: 1, memory: { workingSetSize: 4096, peakWorkingSetSize: 8192, privateBytes: 1024 } },
    { pid: 2, memory: { workingSetSize: 4096, peakWorkingSetSize: 8192 } },
  ])

  expect(memory).toEqual(
    new Map([
      [1, MiB],
      [2, 4 * MiB],
    ]),
  )
})

it.runIf(process.platform === "darwin")(
  "reads how much memory a macOS process really uses, and skips one that has exited",
  async () => {
    const exited = 999_999
    const before = await readFootprints([process.pid, exited])
    const held = Buffer.alloc(256 * MiB, 1)
    const after = await readFootprints([process.pid])
    const growth = (after.get(process.pid) ?? 0) - (before.get(process.pid) ?? 0)

    expect(before.has(exited)).toBe(false)
    expect(Math.abs(growth - held.length)).toBeLessThan(64 * MiB)
  },
)
