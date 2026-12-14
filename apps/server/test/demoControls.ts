import { randomUUID } from "node:crypto"
import type { EventEmitter } from "node:events"
import { existsSync, readdirSync, rmSync, watch, writeFileSync } from "node:fs"
import { join } from "node:path"

export const demoControls = (home: string) => {
  const github = join(home, "github-offline")
  const pending = join(home, "github-comment")

  const comment = {
    queue: () => writeFileSync(pending, ""),
    take: () => {
      if (!existsSync(pending)) return false
      rmSync(pending)

      return true
    },
  }

  const offline = {
    active: () => existsSync(github),
    set: (enabled: boolean) => {
      if (enabled) writeFileSync(github, "")
      else rmSync(github, { force: true })
    },
  }

  // WARNING: A new hold may already exist when the watcher delivers the previous release.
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

    return new Promise<void>((resolve) => {
      const finish = () => {
        watcher.close()
        response.off("close", finish)
        resolve()
      }

      const released = () => {
        if (existsSync(join(home, hold))) return
        console.log("Releasing a model response")
        finish()
      }

      const watcher = watch(home, released)
      response.once("close", finish)
      released()
    })
  }

  return { offline, comment, held, waitForReplies }
}
