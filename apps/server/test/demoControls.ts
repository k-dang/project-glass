import { randomUUID } from "node:crypto"
import type { EventEmitter } from "node:events"
import { existsSync, readdirSync, rmSync, unwatchFile, watchFile, writeFileSync } from "node:fs"
import { join } from "node:path"

export const demoControls = (home: string) => {
  const github = join(home, "github-offline")

  const queued = (name: string) => {
    const pending = join(home, name)

    return {
      queue: () => writeFileSync(pending, ""),
      take: () => {
        if (!existsSync(pending)) return false
        rmSync(pending)

        return true
      },
    }
  }

  const comment = queued("github-comment")
  const push = queued("github-push")

  const offline = {
    active: () => existsSync(github),
    set: (enabled: boolean) => {
      if (enabled) writeFileSync(github, "")
      else rmSync(github, { force: true })
    },
  }

  const holds = () => readdirSync(home).filter((name) => name.startsWith("replies-held-"))

  const held = {
    active: () => holds().length > 0,
    set: (enabled: boolean) => {
      const current = holds()

      if (!enabled) {
        for (const name of current) rmSync(join(home, name), { force: true })
      } else if (!current.length) writeFileSync(join(home, `replies-held-${randomUUID()}`), "")
    },
  }

  const waitForReplies = (response: EventEmitter) => {
    const [hold] = holds()

    if (!hold) return undefined

    console.log("Holding a model response")

    const file = join(home, hold)

    return new Promise<void>((resolve) => {
      const finish = () => {
        unwatchFile(file, released)
        response.off("close", finish)
        resolve()
      }

      const released = () => {
        if (existsSync(file)) return
        console.log("Releasing a model response")
        finish()
      }

      watchFile(file, { interval: 100 }, released)
      response.once("close", finish)
      released()
    })
  }

  return { offline, comment, push, held, waitForReplies }
}
