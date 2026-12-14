import { type ChildProcess, fork } from "node:child_process"
import { closeSync, mkdirSync, openSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { DEMO_MINUTES, type WorkspaceScenario } from "./demoHome.ts"

const PASSED_THROUGH = [
  "PATH",
  "SystemRoot",
  // WARNING: Without these pi falls back to WSL bash, which cannot use Windows git worktrees.
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ComSpec",
  "PATHEXT",
  "LANG",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "SystemDrive",
  "WINDIR",
]

const demoEnvironment = (home: string) => ({
  ...Object.fromEntries(
    PASSED_THROUGH.flatMap((key) => {
      const value = process.env[key]

      return value === undefined ? [] : [[key, value]]
    }),
  ),
  HOME: home,
  USERPROFILE: home,
  APPDATA: home,
  LOCALAPPDATA: home,
  TEMP: home,
  TMP: home,
  TMPDIR: home,
  GLASS_HOME: home,
  PI_OFFLINE: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ALLOW_PROTOCOL: "file:http",
})

export const startDemoWorkspace = async (
  home: string,
  scenario: WorkspaceScenario,
  options: {
    signal?: AbortSignal
    logFile?: string
    build?: { demo: string; server: string }
    scale?: string | undefined
    transcripts?: string
    persist?: boolean
  } = {},
) => {
  const { signal } = options
  signal?.throwIfAborted()
  const env = demoEnvironment(home)
  const schema = import("effect/Schema")

  const everyday = scenario === "everyday"
  const build = options.build?.demo ?? join(import.meta.dirname, "..", "dist-demo")
  const server = options.build?.server ?? join(import.meta.dirname, "..", "dist")

  const logFile =
    options.logFile ?? join(import.meta.dirname, "../../../.verify", basename(home), "services.log")

  mkdirSync(dirname(logFile), { recursive: true })
  console.log(`Starting local demo services; log: ${logFile}`)
  const log = openSync(logFile, "a")

  let child: ChildProcess

  try {
    child = fork(join(build, "serveDemoWorkspace.mjs"), [home, scenario], {
      execArgv: [],
      env: {
        ...env,
        GLASS_AGENT_HOST_BUNDLE: join(server, "agentHost.mjs"),
        GLASS_FAKE_SCALE: options.scale,
        GLASS_REPLAYED_TRANSCRIPTS: options.transcripts,
        GLASS_DEMO_TEMP_ROOT: tmpdir(),
      },
      detached: options.persist ?? false,
      signal,
      stdio: ["ignore", log, log, "ipc"],
    })
  } finally {
    closeSync(log)
  }

  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()))
  const interrupt = () => child.kill()

  if (!signal) {
    process.on("SIGINT", interrupt)
    process.on("SIGTERM", interrupt)
  }

  const timer = setTimeout(interrupt, everyday ? DEMO_MINUTES * 60_000 : 60_000)

  try {
    const message = await new Promise<unknown>((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", () => reject(new Error("Local demo services stopped before startup")))
      child.once("message", resolve)
    })

    const Schema = await schema

    const { environment, preparation } = Schema.decodeUnknownSync(
      Schema.Struct({
        environment: Schema.Record(Schema.String, Schema.String),
        preparation: Schema.optional(
          Schema.Struct({ summary: Schema.String, prepared: Schema.Number }),
        ),
      }),
    )(message)

    if (preparation)
      console.log(`Demo prepared in ${preparation.prepared} ms (${preparation.summary})`)

    signal?.throwIfAborted()

    if (child.killed || child.exitCode !== null || child.signalCode !== null)
      throw new Error("Local demo services stopped during startup")

    return { child, closed, env: { ...env, ...environment } }
  } catch (error) {
    child.kill()
    await closed
    throw new Error(`Could not start the ${scenario} demo. See ${logFile}`, { cause: error })
  } finally {
    clearTimeout(timer)
    process.off("SIGINT", interrupt)
    process.off("SIGTERM", interrupt)
  }
}

// WARNING: The endpoint includes the backend token. Forward it over the two private child channels only.
export const seedWorkspace = (electron: ChildProcess, services: ChildProcess) => {
  electron.once("message", (endpoint) => {
    services.send(endpoint, (error) => {
      if (error) electron.kill()
    })
  })
}
