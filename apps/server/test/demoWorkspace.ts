import { type ChildProcess, fork } from "node:child_process"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { type DemoPreparation, prepareFakeHome, type WorkspaceScenario } from "./demoHome.ts"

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
  log: number | "inherit",
  signal?: AbortSignal,
  options: DemoPreparation & {
    scale?: string | undefined
    transcripts?: string
    persist?: boolean
  } = {},
) => {
  const env = demoEnvironment(home)
  const schema = import("effect/Schema")

  const everyday = scenario === "everyday"
  const backend = options.backend ?? join(import.meta.dirname, "..", "dist-fake", "fakeBackend.mjs")

  if (everyday) {
    const temp = tmpdir()
    await prepareFakeHome(
      {
        ...env,
        GLASS_FAKE_SCALE: options.scale,
        TEMP: temp,
        TMP: temp,
        TMPDIR: temp,
        GLASS_REPLAYED_TRANSCRIPTS: options.transcripts,
      },
      backend,
      options,
    )
    signal?.throwIfAborted()
  }

  const args = everyday ? [] : [home, scenario]

  if (options.persist) args.push("--persist")

  const child = fork(
    everyday ? backend : join(import.meta.dirname, "serveDemoWorkspace.ts"),
    args,
    {
      execArgv: everyday ? [] : ["--import", import.meta.resolve("jiti/register")],
      env: { ...env, GLASS_FAKE_SCALE: options.scale },
      detached: options.persist ?? false,
      signal,
      stdio: ["ignore", log, log, "ipc"],
    },
  )

  const timer = setTimeout(() => child.kill(), 60_000)

  try {
    const settings = await new Promise<Record<string, string>>((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", () => reject(new Error("Local demo services stopped before startup")))
      child.once("message", (message) => {
        resolve(
          schema.then((Schema) =>
            Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.String))(message),
          ),
        )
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
export const seedWorkspace = (electron: ChildProcess, services: ChildProcess) => {
  electron.once("message", (endpoint) => {
    services.send(endpoint, (error) => {
      if (error) electron.kill()
    })
  })
}
