import { GLASS_ID, sandboxBrowserPartition } from "@glass/contracts/desktop"
import { rm } from "node:fs/promises"
import { join } from "node:path"

export const sandboxPartitions = <T>(
  sessionData: string,
  open: Map<string, T>,
  close: (session: T) => Promise<void>,
) => {
  const directory = join(sessionData, "Partitions")
  const retired = new Map<string, Promise<"deleted" | "deferred"> | undefined>()

  const remove = async (threadId: string) => {
    const session = open.get(threadId)

    if (session !== undefined) {
      await close(session)
      open.delete(threadId)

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

    const pending = Promise.resolve()
      .then(() => remove(threadId))
      .catch((cause: unknown) => {
        retired.set(threadId, undefined)
        throw cause
      })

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
