import type { ChildProcess, Serializable } from "node:child_process"
import { existsSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs"
import { join } from "node:path"

const stop = () => process.exit(0)

const announce = (
  environment: Record<string, string>,
  preparation?: { summary: string; prepared: number },
) => process.send!({ environment, preparation })

export const followLauncher = () => {
  process.once("disconnect", stop)

  const incoming = new Promise<unknown>((resolve) => {
    process.on("message", (message) => {
      // WARNING: Only verification outlives the launcher, once it has saved the helper PID.
      if (message === "registered") process.off("disconnect", stop)
      else resolve(message)
    })
  })

  return { announce, incoming }
}

const DEMO_READY = "demo-ready"

const DASHBOARD_PAINTED = "dashboard-painted"

const DEMO_FAILED = "demo-failed"

export const DEMO_MINUTES = 5

export const DEMO_SCENARIOS = ["everyday", "empty", "permission"]

export type WorkspaceScenario = "everyday" | "empty" | "permission"

export const workspaceScenario = (scenario: string | undefined): WorkspaceScenario =>
  scenario === "empty" || scenario === "permission" ? scenario : "everyday"

export const dataOf = (home: string) => join(home, ".project-glass")

// WARNING: The endpoint includes the backend token. Send it over the services helper's private channel only.
export const sendEndpoint = (services: ChildProcess, endpoint: Serializable) =>
  new Promise<void>((sent, failed) =>
    services.send(endpoint, (error) => (error ? failed(error) : sent())),
  )

export const seedingState = (home: string) =>
  existsSync(join(dataOf(home), DEMO_FAILED))
    ? "failed"
    : existsSync(join(dataOf(home), DEMO_READY))
      ? "seeded"
      : "seeding"

export const demoSeeded = async (home: string, signal?: AbortSignal) => {
  await waitForMarker(home, DEMO_READY, signal)

  return readFileSync(join(dataOf(home), DEMO_READY), "utf8")
}

export const dashboardPainted = (
  scenario: WorkspaceScenario | undefined,
) => `new Promise((resolve, reject) => {
  const ready = () => {
    const dashboard = document.querySelector('[data-slot="dashboard"][data-backend-connected="true"]')
    if (!dashboard) return false
    if (${scenario !== "everyday"}) return true
    return dashboard.querySelector('ol[aria-label="Queue"]')?.textContent.includes("Agent review ready")
      && dashboard.querySelector('ul[aria-label="Open to-dos"] > li') !== null
  }
  let frame
  const check = () => {
    if (!ready()) {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      return
    }
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        observer.disconnect()
        clearTimeout(deadline)
        resolve()
      })
    })
  }
  const observer = new MutationObserver(check)
  const deadline = setTimeout(() => {
    observer.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
    reject(new Error("The demo Dashboard did not connect and paint"))
  }, ${scenario ? DEMO_MINUTES * 60_000 : 60_000})
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributeFilter: ["data-backend-connected"] })
  check()
})`

export const demoWindowPreload = join(import.meta.dirname, "demoWindow.cjs")

export const configureDemoWindow = (
  home: string,
  env: NodeJS.ProcessEnv,
  {
    scenario,
    controls,
  }: {
    readonly scenario: WorkspaceScenario | undefined
    readonly controls?: WorkspaceScenario | undefined
  },
) => {
  rmSync(join(dataOf(home), DASHBOARD_PAINTED), { force: true })

  env["GLASS_DEMO_WINDOW"] = scenario ?? "reconnect"

  if (controls) env["GLASS_DEMO_CONTROLS"] = controls

  return async () => {
    await waitForMarker(home, DASHBOARD_PAINTED)

    if (scenario === "permission" && controls) console.log(await demoSeeded(home))
  }
}

// WARNING: waitForMarker reads a marker as soon as it exists, so it must appear whole.
const writeMarker = (path: string, report: string) => {
  writeFileSync(path + ".tmp", report)
  renameSync(path + ".tmp", path)
}

export const markDemoSeeded = (data: string, report: string) =>
  writeMarker(join(data, DEMO_READY), report)

export const markDemoFailed = (data: string, reason: string) =>
  writeMarker(join(data, DEMO_FAILED), reason)

export const forgetDemoFailure = (home: string) =>
  rmSync(join(dataOf(home), DEMO_FAILED), { force: true })

export const markDashboardPainted = (home: string) =>
  writeFileSync(join(dataOf(home), DASHBOARD_PAINTED), "")

const waitForMarker = (home: string, marker: string, signal?: AbortSignal) =>
  new Promise<void>((seeded, failed) => {
    const data = dataOf(home)

    const aborted = () => settle(() => failed(signal?.reason))

    const settle = (outcome: () => void) => {
      clearTimeout(deadline)
      watcher.close()
      signal?.removeEventListener("abort", aborted)
      outcome()
    }

    const check = () => {
      if (existsSync(join(data, DEMO_FAILED)))
        settle(() =>
          failed(
            new Error(`Seeding the demo failed:\n${readFileSync(join(data, DEMO_FAILED), "utf8")}`),
          ),
        )
      else if (existsSync(join(data, marker))) settle(seeded)
    }

    const watcher = watch(data, (_event, name) => {
      if (name === marker || name === DEMO_FAILED) check()
    })

    const deadline = setTimeout(
      () =>
        settle(() =>
          failed(
            new Error(
              marker === DASHBOARD_PAINTED
                ? "The demo Dashboard did not paint"
                : `The demo wasn't seeded after ${DEMO_MINUTES} minutes`,
            ),
          ),
        ),
      DEMO_MINUTES * 60_000,
    )

    signal?.addEventListener("abort", aborted)
    check()
  })
