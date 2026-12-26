import { type ChildProcess, fork } from "node:child_process"
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import * as Predicate from "effect/Predicate"
import { DEMO_MINUTES, type WorkspaceScenario } from "./demoHome.ts"

const PASSED_THROUGH = [
  "PATH",
  "SystemRoot",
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

const lastWords = (logFile: string, from: number) =>
  readFileSync(logFile)
    .subarray(from)
    .toString("utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.startsWith('{"at":'))
    .slice(-30)
    .join("\n")

export const startDemoWorkspace = async (
  home: string,
  scenario: WorkspaceScenario,
  options: {
    signal?: AbortSignal
    logFile?: string
    build?: { demo: string; server: string }
    scale?: string | undefined
    galleryTestDir?: string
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

  const logFile = options.logFile ?? join(home, "services.log")

  mkdirSync(dirname(logFile), { recursive: true })
  console.log(`Starting local demo services; log: ${logFile}`)
  const log = openSync(logFile, "a")
  const logStart = fstatSync(log).size

  let child: ChildProcess

  try {
    child = fork(join(build, "serveDemoWorkspace.mjs"), [home, scenario], {
      execArgv: [],
      env: {
        ...env,
        GLASS_AGENT_HOST_BUNDLE: join(server, "agentHost.mjs"),
        GLASS_FAKE_SCALE: options.scale,
        GLASS_GALLERY_TEST_DIR: options.galleryTestDir,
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

  const minutes = everyday ? DEMO_MINUTES : 1
  let timedOut = false

  const timer = setTimeout(() => {
    timedOut = true
    interrupt()
  }, minutes * 60_000)

  try {
    const message = await new Promise<unknown>((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code, killedBy) =>
        reject(
          new Error(
            timedOut
              ? `it wasn't ready after ${minutes} min`
              : `its services stopped with ${killedBy ?? `exit code ${code}`}`,
          ),
        ),
      )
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
      throw new Error("its services stopped during startup")

    return { child, closed, env: { ...env, ...environment } }
  } catch (error) {
    child.kill()
    await closed
    const reason = Predicate.isError(error) ? error.message : String(error)

    throw new Error(
      `Could not start the ${scenario} demo: ${reason}. See ${logFile}\n${lastWords(logFile, logStart)}`,
      { cause: error },
    )
  } finally {
    clearTimeout(timer)
    process.off("SIGINT", interrupt)
    process.off("SIGTERM", interrupt)
  }
}
