import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createConnection } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { installFakeSandboxProvider } from "./fakeSandboxProvider"
import { isolatedHome } from "./harness"

const fakeSandboxes = Effect.gen(function* () {
  const home = yield* isolatedHome
  const root = join(home, "sandboxes")

  const sandboxes = installFakeSandboxProvider(home, {
    root,
    cloneFrom: "unused",
    piCommand: "unused",
    claudeCommand: "unused",
  })

  const folder = join(root, "agent")
  const checkout = join(folder, "checkout")
  yield* Effect.promise(() => mkdir(checkout, { recursive: true }))

  return { folder, checkout, remove: () => Effect.tryPromise(() => sandboxes.remove("agent")) }
})

it.live("a stale Sandbox record leaves an unrelated process alone", () =>
  Effect.gen(function* () {
    const { folder, remove } = yield* fakeSandboxes

    const bundle = join(folder, "agentHost.mjs")
    yield* Effect.promise(() => writeFile(bundle, "process.stdin.resume(); process.send('ready')"))

    const other = spawn(process.execPath, [bundle, `--glass-sandbox=${randomUUID()}`], {
      stdio: ["pipe", "ignore", "ignore", "ipc"],
      windowsHide: true,
    })

    const started = once(other, "message")
    yield* Effect.addFinalizer(() => Effect.sync(() => other.kill()))
    yield* Effect.promise(() => started)
    assert.isDefined(other.pid)

    yield* Effect.promise(() =>
      writeFile(
        join(folder, "host.json"),
        JSON.stringify({ pid: other.pid, launchId: randomUUID(), port: 1234, token: "stale" }),
      ),
    )

    yield* remove()

    assert.isFalse(existsSync(folder))
    assert.isTrue(process.kill(other.pid, 0))
  }),
)

it.live("removes a Sandbox, killing Agent harnesses even in their own process groups", () =>
  Effect.gen(function* () {
    const { folder, checkout, remove } = yield* fakeSandboxes

    const program = `
        const server = require("node:net").createServer(socket => {
          socket.on("data", () => socket.write("still running"))
        })
        server.listen(0, "127.0.0.1", () => process.send(server.address().port))
      `

    const bundle = join(folder, "agentHost.mjs")
    yield* Effect.promise(() =>
      writeFile(
        bundle,
        `
            import { spawn } from "node:child_process"
            const child = spawn(
              process.execPath, ["-e", ${JSON.stringify(program)}],
              { cwd: ${JSON.stringify(checkout)}, detached: true, stdio: ["ignore", "ignore", "inherit", "ipc"] }
            )
            child.on("message", port => {
              process.stdout.write(JSON.stringify({ pid: child.pid, port }) + "\\n")
            })
          `,
      ),
    )

    const launchId = randomUUID()

    const host = spawn(process.execPath, [bundle, `--glass-sandbox=${launchId}`], {
      cwd: folder,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
    })

    const output = createInterface({ input: host.stdout })
    let programPid: number | undefined

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        output.close()
        host.kill("SIGKILL")

        if (programPid !== undefined) {
          try {
            process.kill(programPid, "SIGKILL")
          } catch {}
        }
      }),
    )

    const [line] = yield* Effect.promise(() => once(output, "line"))
    const address: { pid: number; port: number } = JSON.parse(line)
    programPid = address.pid
    const socket = createConnection(address.port, "127.0.0.1")
    yield* Effect.addFinalizer(() => Effect.sync(() => socket.destroy()))
    yield* Effect.promise(() => once(socket, "connect"))

    const reply = new Promise<string | null>((resolve) => {
      socket.once("data", (data) => resolve(data.toString()))
      socket.once("close", () => resolve(null))
      socket.once("error", () => resolve(null))
    })

    yield* Effect.promise(() =>
      writeFile(
        join(folder, "host.json"),
        JSON.stringify({ pid: host.pid, launchId, port: address.port, token: "test" }),
      ),
    )
    yield* remove()
    assert.isFalse(existsSync(folder))
    socket.write("probe")
    assert.isNull(yield* Effect.promise(() => reply))
    programPid = undefined
  }),
)
