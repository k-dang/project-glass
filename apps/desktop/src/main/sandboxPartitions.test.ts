import { sandboxBrowserPartition } from "@glass/contracts/desktop"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vite-plus/test"
import { sandboxPartitions } from "./sandboxPartitions"

const name = (id: string) => sandboxBrowserPartition(id).slice("persist:".length)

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

  const close = vi.fn<(id: string) => Promise<void> | undefined>((id) =>
    id === live ? Promise.resolve() : undefined,
  )

  const panes = sandboxPartitions(root, close)
  expect(await Promise.all([panes.forget(live), panes.forget(live), panes.forget(closed)])).toEqual(
    ["deferred", "deferred", "deleted"],
  )
  expect(close).toHaveBeenCalledTimes(2)
  expect(panes.retired(live)).toBe(true)
  expect((await readdir(directory)).toSorted()).toEqual([name(live), name(kept)].toSorted())
  expect(() => panes.forget("../glass-browser")).toThrow("No such Sandbox Thread")

  expect(await sandboxPartitions(root, () => undefined).forget(live)).toBe("deleted")

  expect(await readdir(directory)).toEqual([name(kept)])
})
