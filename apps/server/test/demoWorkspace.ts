import { Schema } from "effect"
import { type ChildProcess, fork } from "node:child_process"
import { join } from "node:path"
import type { WorkspaceScenario } from "./demoHome"

const environmentOf = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.String))

const PASSED_THROUGH = [
  "PATH",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "LANG",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "SystemDrive",
  "WINDIR",
]

const demoEnvironment = (home: string): NodeJS.ProcessEnv => ({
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
  log: number | "inherit",
  signal?: AbortSignal,
) => {
  const env = demoEnvironment(home)

  const child = fork(join(import.meta.dirname, "serveDemoWorkspace.ts"), [home, scenario], {
    execArgv: ["--import", import.meta.resolve("jiti/register")],
    env,
    detached: true,
    signal,
    stdio: ["ignore", log, log, "ipc"],
  })

  const timer = setTimeout(() => child.kill(), 60_000)

  try {
    const settings = await new Promise<Record<string, string>>((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", () => reject(new Error("Local demo services stopped before startup")))
      child.once("message", (message) => {
        try {
          resolve(environmentOf(message))
        } catch (error) {
          reject(error)
        }
      })
    })

    return { child, env: { ...env, ...settings } }
  } catch (error) {
    child.kill()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

// WARNING: The endpoint includes the backend token. Forward it over the two private child channels only.
export const seedPermission = (electron: ChildProcess, services: ChildProcess) => {
  electron.once("message", (endpoint) => {
    services.send(endpoint, (error) => {
      if (error) electron.kill()
    })
  })
}
