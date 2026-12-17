import { GLASS_ID, sandboxBrowserPartition } from "@glass/contracts/desktop"
import { rm } from "node:fs/promises"
import { join } from "node:path"

export const sandboxPartitions = (
  sessionData: string,
  closeIfOpen: (id: string) => Promise<void> | undefined,
) => {
  const directory = join(sessionData, "Partitions")
  const retired = new Map<string, Promise<"deleted" | "deferred">>()

  const remove = async (threadId: string) => {
    const closing = closeIfOpen(threadId)

    if (closing !== undefined) {
      await closing

      return "deferred" as const
    }

    const name = sandboxBrowserPartition(threadId).slice("persist:".length)
    await rm(join(directory, name), { recursive: true, force: true })

    return "deleted" as const
  }

  const forget = (threadId: string) => {
    if (!GLASS_ID.test(threadId)) throw new Error("No such Sandbox Thread")
    const current = retired.get(threadId)

    if (current !== undefined) return current

    const pending = Promise.resolve().then(() => remove(threadId))
    retired.set(threadId, pending)

    return pending
  }

  return {
    forget,
    retired: (id: string) => retired.has(id),
    removeShared: () =>
      rm(join(directory, "glass-browser-sandbox"), { recursive: true, force: true }),
  }
}
