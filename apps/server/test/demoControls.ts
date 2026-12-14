import { existsSync, rmSync, watch, writeFileSync } from "node:fs"
import { join } from "node:path"

const flag = (file: string) => ({
  active: () => existsSync(file),
  set: (enabled: boolean) => {
    if (enabled) writeFileSync(file, "")
    else rmSync(file, { force: true })
  },
})

export const demoControls = (home: string) => {
  const offline = flag(join(home, "github-offline"))
  const held = flag(join(home, "replies-held"))

  let pending: Promise<void> | undefined

  const waitForReplies = () => {
    if (!held.active()) return undefined

    console.log("Holding a model response")
    pending ??= new Promise<void>((resolve) => {
      const released = () => {
        if (held.active()) return
        watcher.close()
        console.log("Releasing model responses")
        resolve()
      }

      const watcher = watch(home, released)
      released()
    }).finally(() => {
      pending = undefined
    })

    return pending
  }

  return { offline, held, waitForReplies }
}
