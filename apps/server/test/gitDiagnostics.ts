import { Schema } from "effect"
import { ChildProcess } from "node:child_process"
import { type ChannelListener, tracingChannel } from "node:diagnostics_channel"
import { appendFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { beforeEach } from "vite-plus/test"

const now = Date.now

const spawns = tracingChannel("child_process.spawn").start

const requests = (pid: number) => join(tmpdir(), `taskkill-${pid}.log`)

const trackTaskkill = (child: ChildProcess, started: number) => {
  const index = child.spawnargs.findIndex((arg) => arg.toLowerCase() === "/pid")
  const target = Number(child.spawnargs[index + 1])

  if (index < 0 || !Number.isInteger(target)) return

  const record = (event: string) => {
    try {
      appendFileSync(
        requests(target),
        `worker=${process.pid} taskkill=${child.pid} target=${target} ${event}\n`,
      )
    } catch {
      console.warn("Could not record taskkill")
    }
  }

  child.once("spawn", () => record(`started=${started}`))
  child.once("exit", (code) => record(`ended=${now()} exit=${code}`))
}

const cleanupFor = (pid: number) => {
  try {
    return readFileSync(requests(pid), "utf8")
  } catch {
    return "No taskkill record available for this PID"
  }
}

const isSpawn = Schema.is(Schema.Struct({ process: Schema.instanceOf(ChildProcess) }))

beforeEach(({ onTestFailed }) => {
  const start: ChannelListener = (event) => {
    if (!isSpawn(event)) return

    const child = event.process

    const name = basename(child.spawnfile)
      .toLowerCase()
      .replace(/\.exe$/, "")

    const started = now()

    if (name === "taskkill") return trackTaskkill(child, started)

    if (name !== "git") return

    child.once("exit", (code, signal) => {
      const pid = child.pid

      if (code === 0 || pid === undefined) return

      const ended = now()

      const command = child.spawnargs.find((arg) =>
        /^(add|clone|fetch|upload-pack|diff|status|read-tree|init|rev-parse|update-ref)$/.test(arg),
      )

      onTestFailed(() => {
        console.warn(
          `git ${command ?? "other"} worker=${process.pid} pid=${pid} started=${started} ended=${ended} exit=${code} signal=${signal}`,
          cleanupFor(pid),
        )
      })
    })
  }

  spawns.subscribe(start)

  return () => spawns.unsubscribe(start)
})
