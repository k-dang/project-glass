// @vitest-environment happy-dom
import type { ResourceUsage } from "@glass/contracts/desktop"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { useResourceUsage } from "./ResourceUsage"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("serializes samples, retries after failure, and stops even with a request in flight", async () => {
  vi.useFakeTimers()
  const first = Promise.withResolvers<ResourceUsage>()
  const last = Promise.withResolvers<ResourceUsage>()
  const sample: ResourceUsage = { cpuPercent: 2, memoryBytes: 248 * 1024 ** 2, processes: [] }

  const resourceUsage = vi
    .fn<() => Promise<ResourceUsage>>()
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new Error("IPC unavailable"))
    .mockReturnValueOnce(last.promise)

  vi.stubGlobal("glass", { resourceUsage })
  const hook = renderHook(useResourceUsage)

  await act(() => vi.advanceTimersByTimeAsync(10000))
  expect(resourceUsage).toHaveBeenCalledTimes(1)

  await act(async () => {
    first.resolve(sample)
    await first.promise
  })
  expect(hook.result.current.usage).toEqual(sample)
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(hook.result.current.usage).toBeNull()
  expect(hook.result.current.trend).toEqual([{ cpu: 2, ram: 248 * 1024 ** 2 }])
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(resourceUsage).toHaveBeenCalledTimes(3)

  hook.unmount()
  await act(async () => {
    last.resolve(sample)
    await last.promise
  })
  await vi.advanceTimersByTimeAsync(10000)
  expect(resourceUsage).toHaveBeenCalledTimes(3)
})
