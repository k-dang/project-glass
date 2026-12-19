import { AgentHarness } from "@glass/contracts"
import { Predicate, Schema } from "effect"
import { execFile, execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { removeFolder } from "../src/removeFolder.ts"
import { connect, createServer, type Socket } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { isolatedGitEnv } from "../src/gitEnv.ts"
import type { AgentModels, Plugin } from "@glass/plugin"
import { hostPort } from "../src/agentHost/protocol.ts"
import { portOf } from "./ports.ts"
import { syntheticCheckout } from "./syntheticCheckout.ts"
import { whenExists } from "./whenExists.ts"

const FakeSandboxSettings = Schema.Struct({
  root: Schema.String,
  cloneFrom: Schema.NullOr(Schema.String),
  piCommand: Schema.String,
  claudeCommand: Schema.String,
  home: Schema.optional(Schema.String),
})

export type FakeSandboxSettings = typeof FakeSandboxSettings.Type

const readSettings = (path: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(FakeSandboxSettings))(readFileSync(path, "utf8"))

const FakeSandbox = Schema.Struct({
  folder: Schema.String,
  ingressPort: Schema.optional(Schema.Int),
})

const decodeSandbox = Schema.decodeUnknownSync(FakeSandbox)

const dropping = (folder: string) => existsSync(join(folder, "dropped"))

const droppedAll = (folder: string) => join(folder, "dropped-all")

const INGRESS_PATH = "/fake-ingress"

const HostFile = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Int.check(Schema.isGreaterThan(0)),
    launchId: Schema.String.check(Schema.isUUID()),
    port: Schema.Int,
    token: Schema.String,
  }),
)

const bundleIn = (folder: string) => join(folder, "agentHost.mjs")

const hostFileIn = (folder: string) => join(folder, "host.json")

const hostIn = (folder: string) => {
  const path = hostFileIn(folder)

  return existsSync(path)
    ? Schema.decodeUnknownSync(HostFile)(readFileSync(path, "utf8"))
    : undefined
}

const requestLine = /^([A-Z]+) (\S+) HTTP\/1\.1\r$/gm

const notFound = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"

const fromIngressPath = (text: string) => {
  let outside = false

  const rewritten = text.replace(requestLine, (_line, method: string, path: string) => {
    if (!path.startsWith(`${INGRESS_PATH}/`)) outside = true

    return `${method} ${path.slice(INGRESS_PATH.length)} HTTP/1.1\r`
  })

  return outside ? null : rewritten
}

const ingress = (folder: string) =>
  new Promise<number>((resolve, reject) => {
    const open = new Set<Socket>()

    const server = createServer((socket) => {
      const host = hostIn(folder)

      if (dropping(folder) || host === undefined) {
        socket.destroy()

        return
      }

      const upstream = connect(host.port, "127.0.0.1")
      let upgraded = false
      let pending = ""

      const close = () => {
        socket.destroy()
        upstream.destroy()
        open.delete(socket)
      }

      open.add(socket)

      socket.on("data", (chunk) => {
        if (upgraded) {
          upstream.write(chunk)

          return
        }

        pending += chunk.toString("latin1")
        const headersEnd = pending.lastIndexOf("\r\n\r\n") + 4

        if (headersEnd < 4) return

        const headers = pending.slice(0, headersEnd)
        const rest = pending.slice(headersEnd)
        pending = ""
        const rewritten = fromIngressPath(headers)

        if (rewritten === null) {
          socket.end(notFound)
        } else {
          upgraded = /^upgrade: websocket\r$/im.test(headers)
          upstream.write(Buffer.from(rewritten + rest, "latin1"))
        }
      })

      upstream.pipe(socket)
      socket.on("close", close).on("error", close)
      upstream.on("close", close).on("error", close)
    })

    const watching = setInterval(() => {
      const deleted = !existsSync(folder)

      if (deleted || dropping(folder)) for (const socket of open) socket.destroy()

      if (!deleted && dropping(folder) && !existsSync(droppedAll(folder)))
        writeFileSync(droppedAll(folder), "")

      if (deleted) {
        clearInterval(watching)
        server.close()
      }
    }, 20)

    watching.unref()
    server.unref()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve(portOf(server)))
  })

const execFileAsync = promisify(execFile)

const launchArgument = (launchId: string) => `--glass-sandbox=${launchId}`

const killAndAwaitExit = (pid: number, argument: string) =>
  [
    `$target = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    "if (-not $target) { exit 0 }",
    "$null = $target.Handle",
    `$process = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop`,
    "if ($target.HasExited -or -not $process.CommandLine) { exit 0 }",
    `if (-not $process.CommandLine.EndsWith(' ${argument}')) { exit 0 }`,
    `taskkill /PID ${pid} /T /F | Out-Null`,
    "if ($LASTEXITCODE -ne 0 -and -not $target.HasExited) { exit 1 }",
    "$target.WaitForExit()",
  ].join("; ")

const killTree = async ({ pid, launchId }: typeof HostFile.Type) => {
  const argument = launchArgument(launchId)

  if (process.platform === "win32") {
    await execFileAsync(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", killAndAwaitExit(pid, argument)],
      { windowsHide: true },
    )

    return
  }

  const { stdout } = await execFileAsync("ps", ["-A", "-o", "pid=,ppid="])

  const processes = stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [child, parent] = line.trim().split(/\s+/)

      return { pid: Number(child), parent: Number(parent) }
    })

  const command = await execFileAsync("ps", ["-ww", "-p", String(pid), "-o", "args="]).catch(
    (error: NodeJS.ErrnoException) => {
      if (Number(error.code) === 1) return undefined
      throw error
    },
  )

  if (!command?.stdout.trimEnd().endsWith(` ${argument}`)) return

  const tree = new Set([pid])

  for (const parent of tree)
    for (const child of processes) if (child.parent === parent) tree.add(child.pid)

  for (const child of [...tree].toReversed()) {
    try {
      process.kill(child, "SIGKILL")
    } catch (error) {
      if (!(Predicate.hasProperty(error, "code") && error.code === "ESRCH")) throw error
    }
  }
}

const endHost = async (folder: string) => {
  const host = hostIn(folder)

  if (host !== undefined) await killTree(host)
}

const removeSandbox = async (folder: string) => {
  await endHost(folder)
  await removeFolder(folder, 4)
}

const claudeEfforts = ["low", "medium", "high", "xhigh", "max"]

const piModel = { id: "glass-test/gpt-test", name: "gpt-test", efforts: [] }

const sandboxModels: Record<AgentHarness, AgentModels> = {
  "claude-code": {
    defaultModel: { id: "default", name: "Opus", efforts: claudeEfforts },
    models: [
      { id: "opus", name: "Opus", efforts: claudeEfforts },
      { id: "fable", name: "Fable", efforts: claudeEfforts },
      { id: "sonnet", name: "Sonnet", efforts: claudeEfforts },
      { id: "haiku", name: "Haiku", efforts: claudeEfforts },
    ],
  },
  pi: {
    defaultModel: piModel,
    models: [
      piModel,
      {
        id: "glass-test/gpt-test-thinking",
        name: "GPT Test Thinking",
        efforts: ["off", "minimal", "low", "medium", "high"],
      },
    ],
  },
  codex: { defaultModel: null, models: [] },
}

export const fakeSandboxProvider =
  (settingsPath: string): Plugin =>
  (glass) => {
    glass.registerSandboxProvider("fake", {
      name: "Fake Sandboxes",
      harnesses: ["claude-code", "pi"],
      create: async (request, { progress, record }) => {
        const settings = readSettings(settingsPath)

        progress("Creating the Sandbox")
        const folder = join(settings.root, request.threadId)
        mkdirSync(folder, { recursive: true })
        record({ folder })

        progress("Cloning the repository")
        const clone = join(folder, request.folder)

        if (settings.cloneFrom === null) syntheticCheckout(clone, request.branch)
        else {
          const env = isolatedGitEnv()
          execFileSync("git", ["clone", "--quiet", settings.cloneFrom, clone], {
            env,
            windowsHide: true,
          })
          execFileSync(
            "git",
            ["checkout", "--quiet", "-b", request.branch, `origin/${request.baseBranch}`],
            { cwd: clone, env, windowsHide: true },
          )
        }

        record({ folder, ingressPort: await ingress(folder) })
      },
      startHost: async (state, { bundle: source, environment }) => {
        const settings = readSettings(settingsPath)
        const { folder } = decodeSandbox(state)

        if (!existsSync(folder)) throw glass.sandboxGone()

        await endHost(folder)
        const bundle = bundleIn(folder)
        copyFileSync(source, bundle)

        const hostEnv: NodeJS.ProcessEnv = {
          ...process.env,
          ...environment,
          ELECTRON_RUN_AS_NODE: "1",
          GLASS_HOST_PORT: "0",
          GLASS_HOST_ADDRESS: "127.0.0.1",
          GLASS_PI_COMMAND: settings.piCommand,
          GLASS_CLAUDE_COMMAND: settings.claudeCommand,
        }

        if (settings.home !== undefined) {
          hostEnv["HOME"] = settings.home
          hostEnv["USERPROFILE"] = settings.home
        }

        const launchId = randomUUID()

        const host = spawn(process.execPath, [bundle, launchArgument(launchId)], {
          cwd: folder,
          env: hostEnv,
          stdio: ["ignore", "inherit", "inherit", "pipe"],
          detached: process.platform !== "win32",
          windowsHide: true,
        })

        try {
          await once(host, "spawn")

          if (host.pid === undefined) throw new Error("The agent host didn't start")
          writeFileSync(
            hostFileIn(folder),
            Schema.encodeSync(HostFile)({
              pid: host.pid,
              launchId,
              port: await hostPort(host),
              token: environment["GLASS_HOST_TOKEN"] ?? "",
            }),
          )
        } catch (error) {
          host.kill("SIGKILL")
          throw error
        }
      },
      target: async (state) => {
        const { folder, ingressPort } = decodeSandbox(state)

        if (!existsSync(folder)) throw glass.sandboxGone()

        return {
          url: `http://127.0.0.1:${ingressPort}${INGRESS_PATH}`,
          headers: { "x-fake-sandbox": "yes" },
        }
      },
      remove: async (state) => {
        const { folder } = decodeSandbox(state)

        if (!existsSync(folder)) throw glass.sandboxGone()

        await removeSandbox(folder)
      },
      models: async (harness) => sandboxModels[harness],
    })
  }

export const installFakeSandboxProvider = (
  home: string,
  settings: FakeSandboxSettings,
  providerSourcePath = fileURLToPath(import.meta.url),
) => {
  const plugins = join(home, ".project-glass", "plugins")
  const settingsPath = join(home, "fake-sandboxes.json")
  mkdirSync(plugins, { recursive: true })
  mkdirSync(settings.root, { recursive: true })
  writeFileSync(settingsPath, JSON.stringify(settings))
  writeFileSync(
    join(plugins, "fake-sandboxes.ts"),
    `import { fakeSandboxProvider } from ${JSON.stringify(providerSourcePath)}\n` +
      `export default fakeSandboxProvider(${JSON.stringify(settingsPath)})\n`,
  )

  const sandboxFolder = (threadId: string) => join(settings.root, threadId)

  const host = (threadId: string) => {
    const found = hostIn(sandboxFolder(threadId))

    if (found === undefined) throw new Error(`No agent host runs in the Sandbox of ${threadId}`)

    return found
  }

  return {
    dropConnections: (threadId: string) => {
      const folder = sandboxFolder(threadId)
      writeFileSync(join(folder, "dropped"), "")

      return whenExists(droppedAll(folder))
    },
    reconnect: (threadId: string) => {
      rmSync(join(sandboxFolder(threadId), "dropped"))
      rmSync(droppedAll(sandboxFolder(threadId)), { force: true })
    },
    checkout: (threadId: string) => {
      const folder = sandboxFolder(threadId)

      const [clone] = readdirSync(folder, { withFileTypes: true }).filter(
        (entry) => entry.isDirectory() && existsSync(join(folder, entry.name, ".git")),
      )

      if (clone === undefined) throw new Error(`No checkout in the Sandbox of ${threadId}`)

      return join(folder, clone.name)
    },
    killHost: (threadId: string) => killTree(host(threadId)),
    remove: (threadId: string) => removeSandbox(sandboxFolder(threadId)),
    stopHosts: async () => {
      for (const threadId of readdirSync(settings.root)) await endHost(sandboxFolder(threadId))
    },
  }
}
