import { Schema } from "effect"
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { WorkspaceScenario } from "../../../../apps/server/test/demoHome.ts"
import type { Builds } from "./builds.ts"
import { Cdp, cdpJson } from "./cdp.ts"
import { listenerPid } from "./processes.ts"

export const root =
  process.env["VERIFY_GLASS_CHECKOUT"] ?? join(import.meta.dirname, "..", "..", "..", "..")

const runsDir = join(root, ".verify")

export const RENDERER_URL = "glass://app/index.html"

export interface RunState {
  readonly id: string
  readonly github: "real" | "fake"
  readonly services?:
    | {
        readonly scenario: WorkspaceScenario
        readonly scale?: string | undefined
        readonly pid: number
        readonly port: number
      }
    | undefined
  readonly fake?: { readonly pid: number; readonly port: number } | undefined
  readonly otlp: { readonly pid: number; readonly port: number }
  readonly builds: Builds
  readonly realAgents: boolean
  readonly envChanges: Readonly<Record<string, string | null>>
  readonly cdpPort: number
  readonly launchedAt: number
  backendUrl?: string | undefined
}

export const fail = (message: string): never => {
  throw new Error(message)
}

export const runPaths = (id: string) => {
  const dir = join(runsDir, id)
  const state = join(dir, "state")

  return {
    dir,
    state,
    stateFile: join(state, "run.json"),
    fakeModeFile: join(state, "fake-github-mode"),
    folderPick: join(state, "folder-pick"),
    userData: join(state, "user-data"),
    home: join(state, "home"),
    electronLog: join(state, "electron.log"),
    otlpLog: join(dir, "evidence", "otlp-receiver.log"),
    backendLog: join(state, "home", ".project-glass", "backend.log"),
    evidence: join(dir, "evidence"),
    spans: join(dir, "evidence", "spans.jsonl"),
  }
}

export const liveRuns = () =>
  existsSync(runsDir) ? readdirSync(runsDir).filter((id) => existsSync(runPaths(id).stateFile)) : []

export const loadRun = (id: string | undefined): RunState => {
  if (id === undefined) {
    const live = liveRuns()

    if (live.length > 1) fail(`several live runs (${live.join(", ")}); pass --run <id>`)
    id = live[0] ?? fail("no live run; start one with `launch`")
  }

  const file = runPaths(id).stateFile

  if (!existsSync(file)) fail(`run ${id} has no live state`)
  const run: RunState = JSON.parse(readFileSync(file, "utf8"))

  return run
}

export const glassPid = (run: RunState) => listenerPid(run.cdpPort)

const CdpTarget = Schema.Struct({
  type: Schema.String,
  url: Schema.String,
  webSocketDebuggerUrl: Schema.String,
})

export const listTargets = (cdpPort: number) =>
  cdpJson(`http://127.0.0.1:${cdpPort}/json/list`, Schema.Array(CdpTarget))

const findWindow = async (run: RunState) =>
  (await listTargets(run.cdpPort)).find(
    (target) => target.type === "page" && target.url.split("#", 1)[0] === RENDERER_URL,
  )

export const tryOpenWindow = async (run: RunState) => {
  const target = await findWindow(run).catch(() => undefined)

  return target && Cdp.open(target.webSocketDebuggerUrl).catch(() => undefined)
}

export const openWindow = async (run: RunState) =>
  (await tryOpenWindow(run)) ?? fail(`no Glass window at ${RENDERER_URL}; run doctor`)

export const evidenceDir = (id: string) => {
  const dir = runPaths(id).evidence
  mkdirSync(dir, { recursive: true })

  return dir
}

export const stamped = (prefix: string) =>
  `${prefix}-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`
