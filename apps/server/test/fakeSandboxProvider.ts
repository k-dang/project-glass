import { AgentHarness } from "@glass/contracts"
import { Schema } from "effect"
import { execFileSync, spawn } from "node:child_process"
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
import { removeFolder, shutDownHost } from "./glassHome.ts"
import { connect, createServer, type Socket } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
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

const FakeSandbox = Schema.Struct({ folder: Schema.String })

const decodeSandbox = Schema.decodeUnknownSync(FakeSandbox)

const dropping = (folder: string) => existsSync(join(folder, "dropped"))

const droppedAll = (folder: string) => join(folder, "dropped-all")

const ingressPortFile = (folder: string) => join(folder, "ingress-port")

const INGRESS_PATH = "/fake-ingress"

const HostFile = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Int.check(Schema.isGreaterThan(0)),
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

const endHost = async (folder: string) => {
  const host = hostIn(folder)

  if (host !== undefined) await shutDownHost(host)
}

const removeSandbox = async (folder: string) => {
  await endHost(folder)
  await removeFolder(folder)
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
      prepare: async (request) => {
        const settings = readSettings(settingsPath)
        const folder = join(settings.root, request.threadId)

        return {
          state: { folder },
          allocate: async () => {
            mkdirSync(folder, { recursive: true })
            writeFileSync(ingressPortFile(folder), String(await ingress(folder)))

            return async () => {
              const clone = join(folder, request.folder)

              if (settings.cloneFrom === null) {
                syntheticCheckout(clone, request.branch)

                return
              }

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
          },
        }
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

        const host = spawn(process.execPath, [bundle], {
          cwd: folder,
          env: hostEnv,
          stdio: ["ignore", "inherit", "inherit", "pipe"],
          windowsHide: true,
        })

        try {
          await once(host, "spawn")

          if (host.pid === undefined) throw new Error("The agent host didn't start")
          writeFileSync(
            hostFileIn(folder),
            Schema.encodeSync(HostFile)({
              pid: host.pid,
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
        const { folder } = decodeSandbox(state)

        if (!existsSync(folder)) throw glass.sandboxGone()

        return {
          url: `http://127.0.0.1:${readFileSync(ingressPortFile(folder), "utf8")}${INGRESS_PATH}`,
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

export const fakeSandboxes = (home: string, settings: FakeSandboxSettings) => {
  const settingsPath = join(home, "fake-sandboxes.json")
  mkdirSync(settings.root, { recursive: true })
  writeFileSync(settingsPath, JSON.stringify(settings))

  const sandboxFolder = (threadId: string) => join(settings.root, threadId)

  const host = (threadId: string) => {
    const found = hostIn(sandboxFolder(threadId))

    if (found === undefined) throw new Error(`No agent host runs in the Sandbox of ${threadId}`)

    return found
  }

  return {
    settingsPath,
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

      const clone = readdirSync(folder, { withFileTypes: true }).find((entry) =>
        entry.isDirectory(),
      )

      if (clone === undefined) throw new Error(`No checkout in the Sandbox of ${threadId}`)

      return join(folder, clone.name)
    },
    killHost: async (threadId: string) => {
      process.kill(host(threadId).pid, "SIGKILL")
    },
    stopHosts: async () => {
      for (const threadId of readdirSync(settings.root)) await endHost(sandboxFolder(threadId))
    },
  }
}

export const installFakeSandboxProvider = (
  home: string,
  settings: FakeSandboxSettings,
  providerSourcePath = fileURLToPath(import.meta.url),
) => {
  const plugins = join(home, ".project-glass", "plugins")
  mkdirSync(plugins, { recursive: true })
  const sandboxes = fakeSandboxes(home, settings)
  writeFileSync(
    join(plugins, "fake-sandboxes.ts"),
    `import { fakeSandboxProvider } from ${JSON.stringify(providerSourcePath)}\n` +
      `export default fakeSandboxProvider(${JSON.stringify(sandboxes.settingsPath)})\n`,
  )

  return sandboxes
}
