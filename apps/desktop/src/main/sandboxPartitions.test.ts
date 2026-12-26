import { sandboxBrowserPartition } from "@glass/contracts/desktop"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vite-plus/test"
import { sandboxPartitions } from "./sandboxPartitions"

// oxlint-disable-next-line vitest/no-restricted-vi-methods -- One test makes the real rm fail once, as Windows does for a busy folder.
vi.mock("node:fs/promises", { spy: true })

const name = (id: string) => sandboxBrowserPartition(id).slice("persist:".length)

it("keeps a failed live cleanup retired and shares the next attempt", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "glass-partitions-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const id = randomUUID()
  const directory = join(root, "Partitions", name(id))
  await mkdir(directory, { recursive: true })

  const close = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("clear failed"))
    .mockResolvedValue(undefined)

  const open = new Map([[id, "session"]])
  const panes = sandboxPartitions(root, open, close)

  await expect(panes.forget(id)).rejects.toThrow("clear failed")
  expect(panes.retired(id)).toBe(true)
  expect(open.has(id)).toBe(true)
  await expect(Promise.all([panes.forget(id), panes.forget(id)])).resolves.toEqual([
    "deferred",
    "deferred",
  ])
  expect(await panes.forget(id)).toBe("deferred")
  expect(close).toHaveBeenCalledTimes(2)
  expect(open.has(id)).toBe(false)
  expect(await readdir(directory)).toEqual([])
})

it("retries disk cleanup when the partition directory becomes accessible", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "glass-partitions-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const id = randomUUID()
  const directory = join(root, "Partitions")
  const panes = sandboxPartitions(root, new Map(), vi.fn())
  await mkdir(join(directory, name(id)), { recursive: true })
  vi.mocked(rm).mockRejectedValueOnce(new Error("busy"))
  await expect(panes.forget(id)).rejects.toThrow("busy")
  expect(panes.retired(id)).toBe(true)
  expect(await panes.forget(id)).toBe("deleted")
  expect(await readdir(directory)).toEqual([])
})

it("defers a live partition until the next launch and leaves other sign-ins alone", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "glass-partitions-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, "Partitions")
  const live = randomUUID()
  const closed = randomUUID()
  const kept = randomUUID()

  for (const id of [live, closed, kept]) await mkdir(join(directory, name(id)), { recursive: true })

  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const panes = sandboxPartitions(root, new Map([[live, "session"]]), close)
  expect(await Promise.all([panes.forget(live), panes.forget(live), panes.forget(closed)])).toEqual(
    ["deferred", "deferred", "deleted"],
  )
  expect(close).toHaveBeenCalledTimes(1)
  expect(panes.retired(live)).toBe(true)
  expect((await readdir(directory)).toSorted()).toEqual([name(live), name(kept)].toSorted())
  expect(() => panes.forget("../glass-browser")).toThrow("No such Sandbox Thread")

  expect(await sandboxPartitions(root, new Map(), close).forget(live)).toBe("deleted")

  expect(await readdir(directory)).toEqual([name(kept)])
})
