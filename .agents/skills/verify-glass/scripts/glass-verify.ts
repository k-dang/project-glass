#!/usr/bin/env node
import { Predicate, Schema } from "effect"
import { type ChildProcess, spawn } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { basename, delimiter, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"
import { electronArgs } from "../../../../scripts/electronLaunch.ts"
import { pinDesktop, pinServer, workspaceBuild } from "../../../../scripts/pinBuild.ts"
import { type Builds, buildApps, checkBuilds, currentBuilds } from "./builds.ts"
import { Cdp, cdpJson } from "./cdp.ts"
import { processesMentioning, devWindows, isAlive, killTree, listenerPid } from "./processes.ts"
import { formatAreas, formatSummary, type MemorySample, startSampler } from "./memory.ts"
import { summarizeHeap, takeHeapSnapshot } from "./heap.ts"
import { githubMode } from "./launch-options.ts"
import { FAKE_MODES, isFakeMode, serveFakeGitHub } from "./fake-github.ts"
import { folderPickerPid, setFolderPick } from "./folder-pick.ts"
import { serveOtlpReceiver } from "./otlp-receiver.ts"
import { record, SPAN_EXPORT_DELAY_MS } from "./trace.ts"
import { CLICK_MARK, profile, SHOWN_MARK } from "./profile.ts"
import { baseline, compare, stamped } from "./baseline.ts"
import { bench } from "./bench.ts"
import { devBaseline } from "./devStartup.ts"
import { runSteps } from "./steps.ts"
import { writeAgentCommands } from "../../../../apps/server/test/agentCommands.ts"
import {
  DEMO_SCENARIOS,
  configureDemoWindow,
  demoWindowPreload,
  demoSeeded,
  seedingState,
  sendEndpoint,
  workspaceScenario,
  type WorkspaceScenario,
} from "../../../../apps/server/test/demoHome.ts"
import { demoControls } from "../../../../apps/server/test/demoControls.ts"
import { startDemoWorkspace } from "../../../../apps/server/test/demoWorkspace.ts"
import {
  removeFolder,
  removeGlassHome,
  stopAgentHost,
} from "../../../../apps/server/test/glassHome.ts"
import { freePort } from "../../../../apps/server/test/ports.ts"
import { VIEWER } from "../../../../apps/server/test/fakePullRequest.ts"

const root =
  process.env["VERIFY_GLASS_CHECKOUT"] ?? join(import.meta.dirname, "..", "..", "..", "..")

const desktopDir = join(root, "apps", "desktop")

const runsDir = join(root, ".verify")

const isWindows = process.platform === "win32"

const RENDERER_URL = "glass://app/index.html"

const USAGE = `Usage: node .agents/skills/verify-glass/scripts/glass-verify.ts <command> [options]

  launch [--github real|fake] [--fake-mode ok|401|500|down|busy-500] [--no-credentials]
         [--real-agents] [--fail-backend-start] [--demo]
         [--scenario everyday|empty|permission] [--scale <spec>] [--no-build] [--run <id>]
                                         build, start an isolated Glass, wait until ready
                                         every span the backend and agent host end goes to
                                         evidence/spans.jsonl
                                         GitHub defaults to fake; --github real selects live GitHub
                                         Outside demos, every Agent harness is off unless you select
                                         --real-agents, which may incur model charges
                                         --demo runs Glass with the same isolated demo
                                         services and Threads as pnpm dev:fake --scenario everyday
                                         --demo --scenario empty starts the ordinary
                                         server with local services and no seeded workspace
                                         --scenario permission seeds one Claude Code request
                                         --scale passes <spec> to the everyday workspace as
                                         GLASS_FAKE_SCALE, e.g. threads=500,turns=40,busy=3
                                         a demo launch returns once the Dashboard has painted;
                                         its live Threads are still being seeded
  seeded                                 wait until the demo's live Threads are seeded and print
                                         the seeding report; exit 1 with the error if seeding failed
  run <file>|-                           take one command per line, such as click or wait, from a
                                         file or stdin and stop at the first that fails, saving
                                         a screenshot and snapshot of the window as it was;
                                         quote values, and start a line with # for a comment
  doctor                                 read-only health check of the run
  text                                   print the window's visible text
  snapshot <name>                        print the accessibility tree; save evidence/<name>.aria.txt
  screenshot <name>                      save evidence/<name>.png
  click --role <role> --name <name> [--times <n>]
                                         real mouse click on an accessible element; --times 3
                                         selects the paragraph under it
  hover --role <role> --name <name>      move the mouse over an accessible element, for a tooltip or
                                         a control that only a hover shows
  js-click --selector <css> [--text <text>] [--until <text>]
                                         JavaScript click on the first element matching <css>
                                         whose text contains <text>; leaves the renderer's
                                         accessibility off, so it doesn't skew a measurement
                                         --until waits up to 10s for the document to show
                                         <text>, which it must not show before the click;
                                         profile reports the frame that painted it
  type --role <role> --name <name> --text <text>
                                         click the element, then replace its text with <text>
  paste-image <file>                     paste an image file into the focused element, without
                                         touching the system clipboard
  press --key <key> [--meta] [--shift]   press a key (e.g. Enter, ArrowUp) in the focused element,
                                         holding ⌘ with --meta and Shift with --shift
  scroll --by <pixels> [--x <n>] [--y <n>]
                                         turn the wheel over the window, for views that load as you
                                         scroll
  wait --text <text> [--timeout <ms>]    wait until the window shows <text>
  wait --role <role> --name <name> [--timeout <ms>]
                                         wait for an accessible element, such as an icon button
                                         or a field whose name isn't on screen
  memory [--samples <n>] [--interval <ms>] [--gc] [--out <name>]
                                         sample renderer, worker, and process memory to
                                         evidence/<name>.jsonl, then print what moved
  memory --sweep [--dwell <n>] [--interval <ms>] [--gc] [--out <name>]
                                         visit every rail area in turn, sample it while it
                                         settles, then revisit Dashboard and print one row
                                         per area
                                         --gc collects garbage before each sample, so DOM
                                         counts and commit show what is retained, not what
                                         the collector has not reached yet
  heap [--out <name>]                    snapshot the renderer's heap, which freezes the window
                                         meanwhile, and print which objects hold the most memory;
                                         --out keeps evidence/<name>.heapsnapshot, which can hold
                                         private data and the backend's token
  trace [--seconds <n>] [--out <name>]   record the spans that end in the next <n> seconds
                                         (default 30) to evidence/<name>.jsonl, then report
                                         SQL, slowest RPCs, stalls, and streams
  profile [--seconds <n>] [--out <name>] [--invalidations]
                                         record the renderer for <n> seconds (default 30) to
                                         evidence/<name>.trace.json and .cpuprofile, then report
                                         js-click to frame times, long tasks, and CPU self time
                                         --invalidations also names what caused the slowest style
                                         recalculations; its bookkeeping slows the page, so leave
                                         it off when timing
  choose-folder <folder> | --cancel      answer the next "Choose folder…" pick with <folder>, or
                                         cancel it; a pick with nothing set is cancelled
  fake-github <ok|401|500|down|busy-500|lose-draft-replies> change what the run's fake GitHub answers (demo: ok or down)
  fake-github comment                    queue a comment on Rate-limit the public API in a demo
  fake-model <hold|release>              pause or resume scripted agent replies in a demo
  kill-backend                           kill the backend process, as a crash would
  reset                                  discard demo changes and reopen the same scenario
  close-window                           close the window, which leaves Glass in the tray on Windows
  launch-again                           start Glass a second time on the run's data and wait for
                                         that copy to hand over to the running one and exit
  relaunch                               quit Glass and open it again on the same data
  quit                                   quit Glass but keep the run, so relaunch can reopen it
  stop                                   quit Glass, keep logs as evidence, delete run state
  baseline [--scale <spec>] [--launches <n>] [--repeats <n>] [--out <name>] [--no-build]
                                         launch a demo run, then relaunch it <n> times
                                         (default 8), timing each startup and <repeats> rounds
                                         (default 2) of each named workload; write
                                         .verify/baselines/<name>.json, then stop
  dev-baseline [--rounds <n>] [--scale <spec>] [--out <name>]
                                         time pnpm dev:fake <n> times (default 3) each from
                                         cold caches, a reset, a warm start, a switch to the
                                         permission scenario and a return to everyday; write
                                         .verify/baselines/<name>.json with every sample and
                                         its phases
  compare <a.json> <b.json>              print each baseline number of a and b with its change,
                                         marking changes beyond the noise
  bench --base <checkout> --head <checkout> [--base-sha <sha>] [--runner <label>]
        [--out <folder>]
                                         measure two built checkouts in alternating launches and
                                         judge the second against the first by compare's rule;
                                         write bench-result.json, its summary and check run, and
                                         each side's summaries to <folder>
  ps                                     list this checkout's node and Electron processes, naming
                                         the live run each belongs to
  list                                   show runs with live state

snapshot, click, type and wait take --pane to act on the page open in a Browser pane.
memory (without --sweep) and heap take --dev to read the window of a running pnpm dev from any
checkout, and --port <n> to choose one of several; evidence goes to .verify/dev/evidence.
Every command except launch/list takes --run <id>; it defaults to the only live run.`

interface RunState {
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

const fail = (message: string): never => {
  throw new Error(message)
}

const runPaths = (id: string) => {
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

const liveRuns = () =>
  existsSync(runsDir) ? readdirSync(runsDir).filter((id) => existsSync(runPaths(id).stateFile)) : []

const loadRun = (id: string | undefined): RunState => {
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

const saveRun = (run: RunState) =>
  writeFileSync(runPaths(run.id).stateFile, JSON.stringify(run, null, 2))

const portIsOpen = (port: number) =>
  new Promise<boolean>((settle) => {
    const socket = connect(port, "127.0.0.1")
    socket.once("connect", () => {
      socket.end()
      settle(true)
    })
    socket.once("error", () => settle(false))
  })

const glassPid = (run: RunState) => listenerPid(run.cdpPort)

const listProcesses = () => {
  const processes = processesMentioning(root)

  if (processes.length === 0)
    return console.log("(no node or Electron processes from this checkout)")

  const runOf = new Map(
    liveRuns().flatMap((id) => {
      const run = loadRun(id)

      return [glassPid(run), run.fake?.pid, run.services?.pid, run.otlp.pid].flatMap((pid) =>
        pid === undefined ? [] : [[pid, id] as const],
      )
    }),
  )

  for (const { pid, command } of processes) {
    const run = runOf.get(pid)
    console.log(`${String(pid).padStart(7)}  ${run === undefined ? "" : `[run ${run}] `}${command}`)
  }
}

const CdpTarget = Schema.Struct({
  type: Schema.String,
  url: Schema.String,
  webSocketDebuggerUrl: Schema.String,
})

const EmptyResponse = Schema.Struct({})

const listTargets = (cdpPort: number) =>
  cdpJson(`http://127.0.0.1:${cdpPort}/json/list`, Schema.Array(CdpTarget))

const findWindow = async (run: RunState) =>
  (await listTargets(run.cdpPort)).find(
    (target) => target.type === "page" && target.url.split("#", 1)[0] === RENDERER_URL,
  )

const tryOpenWindow = async (run: RunState) => {
  const target = await findWindow(run).catch(() => undefined)

  return target && Cdp.open(target.webSocketDebuggerUrl).catch(() => undefined)
}

const requestQuit = async (run: RunState) => {
  const { webSocketDebuggerUrl } = await cdpJson(
    `http://127.0.0.1:${run.cdpPort}/json/version`,
    Schema.Struct({ webSocketDebuggerUrl: Schema.String }),
  )

  const browser = await Cdp.open(webSocketDebuggerUrl)
  browser.fire("Browser.close")
  browser.close()
}

const openWindow = async (run: RunState) =>
  (await tryOpenWindow(run)) ?? fail(`no Glass window at ${RENDERER_URL}; run doctor`)

const PANE_COMMANDS = ["snapshot", "click", "type", "wait"]

const tryOpenPane = async (run: RunState) => {
  const target = (await listTargets(run.cdpPort)).find(
    ({ type, url }) => type === "webview" && url !== "about:blank",
  )

  return target && Cdp.open(target.webSocketDebuggerUrl)
}

const openPane = async (run: RunState) =>
  (await tryOpenPane(run)) ??
  fail(
    "no page is open in a Browser pane; open Browser in the Thread on screen and type an address",
  )

const BackendState = Schema.Struct({
  endpoint: Schema.optional(Schema.Struct({ url: Schema.String, token: Schema.String })),
  failure: Schema.optional(Schema.Struct({ kind: Schema.String, message: Schema.String })),
})

const backendState = (page: Cdp, timeout = 1000) =>
  page
    .evaluate(
      `Promise.race([
        window.glass.backendFailure().then((failure) => ({ failure })),
        window.glass.backendEndpoint().then((endpoint) => ({ endpoint })),
        new Promise((resolve) => setTimeout(() => resolve({}), ${timeout})),
      ])`,
      BackendState,
      timeout + 1000,
    )
    .catch((): typeof BackendState.Type => ({}))

const backendHealthy = async (endpoint: { url: string; token: string }) => {
  const http = new URL(endpoint.url.replace(/^ws/, "http"))
  http.pathname = "/health"
  http.searchParams.set("token", endpoint.token)
  const response = await fetch(http).catch(() => undefined)

  return response?.ok === true
}

const AxNode = Schema.Struct({
  nodeId: Schema.String,
  ignored: Schema.Boolean,
  role: Schema.optional(Schema.Struct({ value: Schema.String })),
  name: Schema.optional(Schema.Struct({ value: Schema.String })),
  childIds: Schema.optional(Schema.Array(Schema.String)),
  backendDOMNodeId: Schema.optional(Schema.Int),
})

type AxNode = typeof AxNode.Type

const axTree = async (page: Cdp) =>
  (await page.send("Accessibility.getFullAXTree", Schema.Struct({ nodes: Schema.Array(AxNode) })))
    .nodes

const HIDDEN_ROLES = new Set(["none", "generic", "InlineTextBox"])

const isShown = (node: AxNode) => !node.ignored && !HIDDEN_ROLES.has(node.role?.value ?? "")

const formatAxTree = (nodes: ReadonlyArray<AxNode>) => {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const lines: Array<string> = []

  const visit = (node: AxNode, depth: number) => {
    const shown = isShown(node)

    if (shown) {
      const name = node.name?.value ? ` "${node.name.value}"` : ""
      lines.push(`${"  ".repeat(depth)}${node.role?.value ?? "?"}${name}`)
    }

    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId)

      if (child) visit(child, shown ? depth + 1 : depth)
    }
  }

  const first = nodes[0]

  if (first) visit(first, 0)

  return lines.join("\n")
}

const RemoteObject = Schema.Struct({ object: Schema.Struct({ objectId: Schema.String }) })

const Point = Schema.Struct({
  result: Schema.Struct({ value: Schema.Struct({ x: Schema.Number, y: Schema.Number }) }),
})

const jsClick = async (page: Cdp, selector: string, text?: string, until?: string) => {
  const target = `${selector}${text === undefined ? "" : ` "${text}"`}`

  const shownMs = await page.evaluate(
    `(async () => {
      const text = ${JSON.stringify(text ?? "")}
      const until = ${JSON.stringify(until ?? null)}
      const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
        (candidate) => candidate.textContent.includes(text),
      )
      if (element === undefined) return "missing"
      const shows = () => document.body.textContent.includes(until)
      if (until !== null && shows()) return "already shown"
      performance.mark(${JSON.stringify(CLICK_MARK + target)})
      const started = performance.now()
      element.click()
      if (until === null) return null
      if (!shows()) {
        await new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (!shows()) return
            observer.disconnect()
            clearTimeout(timer)
            resolve()
          })
          const timer = setTimeout(() => {
            observer.disconnect()
            reject(new Error(\`"\${until}" did not show within 10s\`))
          }, 10000)
          observer.observe(document.body, { subtree: true, childList: true, characterData: true })
        })
      }
      performance.mark(${JSON.stringify(SHOWN_MARK)} + until)
      return performance.now() - started
    })()`,
    Schema.Union([Schema.Literals(["missing", "already shown"]), Schema.Number, Schema.Null]),
  )

  if (shownMs === "missing") return fail(`nothing matches ${target}`)

  if (shownMs === "already shown")
    return fail(`"${until}" shows before the click; pick text the click brings`)

  return `Clicked ${target}${shownMs === null ? "" : `; "${until}" showed after ${shownMs.toFixed(1)}ms`}`
}

const nearMatches = (nodes: ReadonlyArray<AxNode>, role: string, name: string) => {
  const wanted = name.toLowerCase()
  const named = nodes.filter((node) => isShown(node) && node.name?.value)
  const alike = named.filter((node) => node.name?.value.toLowerCase().includes(wanted))
  const sameRole = named.filter((node) => node.role?.value === role)

  const labels = new Set(
    [...alike, ...sameRole].map((node) => `${node.role?.value} "${node.name?.value.slice(0, 80)}"`),
  )

  return labels.size === 0
    ? "nothing in the window is close"
    : `the window has ${[...labels].slice(0, 8).join(", ")}`
}

const lookUp = async (page: Cdp, role: string, name: string) => {
  const nodes = await axTree(page)

  const id = nodes.find(
    (node) => !node.ignored && node.role?.value === role && node.name?.value === name,
  )?.backendDOMNodeId

  return { id, missing: `no ${role} named "${name}"; ${nearMatches(nodes, role, name)}` }
}

const findElement = async (page: Cdp, role: string, name: string) => {
  const { id, missing } = await lookUp(page, role, name)

  return id ?? fail(missing)
}

const hoverElement = async (page: Cdp, role: string, name: string) => {
  const { object } = await page.send("DOM.resolveNode", RemoteObject, {
    backendNodeId: await findElement(page, role, name),
  })

  const {
    result: { value: at },
  } = await page.send("Runtime.callFunctionOn", Point, {
    objectId: object.objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      const center = (element) => {
        element.scrollIntoView({ block: "nearest" })
        const box = element.getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      }
      const target = this.nodeType === Node.TEXT_NODE ? this.parentElement : this
      const at = center(target)
      const label = target.labels?.[0]
      return label && !target.contains(document.elementFromPoint(at.x, at.y)) ? center(label) : at
    }`,
  })

  await page.send("Input.dispatchMouseEvent", EmptyResponse, { type: "mouseMoved", ...at })

  return at
}

const clickElement = async (page: Cdp, role: string, name: string, times = 1) => {
  const at = await hoverElement(page, role, name)

  for (let clickCount = 1; clickCount <= times; clickCount++) {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", EmptyResponse, {
        type,
        ...at,
        button: "left",
        clickCount,
      })
    }
  }
}

const pasteImage = async (page: Cdp, file: string) => {
  const { result: input } = await page.send(
    "Runtime.evaluate",
    Schema.Struct({ result: Schema.Struct({ objectId: Schema.String }) }),
    { expression: `Object.assign(document.createElement("input"), { type: "file" })` },
  )

  await page.send("DOM.setFileInputFiles", EmptyResponse, {
    files: [file],
    objectId: input.objectId,
  })

  const { result } = await page.send(
    "Runtime.callFunctionOn",
    Schema.Struct({ result: Schema.Struct({ value: Schema.Boolean }) }),
    {
      objectId: input.objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        const clipboardData = new DataTransfer()
        clipboardData.items.add(this.files[0])
        return !document.activeElement.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        )
      }`,
    },
  )

  return result.value
}

const evidenceDir = (id: string) => {
  const dir = runPaths(id).evidence
  mkdirSync(dir, { recursive: true })

  return dir
}

const startDetached = (
  command: string,
  args: Array<string>,
  env: NodeJS.ProcessEnv,
  log: string,
) => {
  const out = openSync(log, "a")

  const child: ChildProcess = spawn(command, args, {
    cwd: root,
    env,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
  })

  child.unref()

  if (child.pid === undefined) throw new Error(`could not start ${command}`)

  return { child, pid: child.pid }
}

const startHelper = async (
  command: string,
  args: Array<string>,
  readyFile: string,
  log: string,
  signal?: AbortSignal,
) => {
  rmSync(readyFile, { force: true })

  const { pid } = startDetached(
    process.execPath,
    [import.meta.filename, command, ...args, readyFile],
    process.env,
    log,
  )

  try {
    const deadline = Date.now() + 10_000

    while (!existsSync(readyFile) && isAlive(pid) && Date.now() < deadline) {
      signal?.throwIfAborted()
      await sleep(100)
    }

    if (!existsSync(readyFile)) {
      throw new Error(`${command.replace(/^__/, "")} did not start; see ${log}`)
    }

    const { port } = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ port: Schema.Int })),
    )(readFileSync(readyFile, "utf8"))

    return { pid, port }
  } catch (error) {
    killTree(pid)
    throw error
  }
}

const withoutGhOnPath = (path: string) =>
  path
    .split(delimiter)
    .filter((dir) => !existsSync(join(dir, isWindows ? "gh.exe" : "gh")))
    .join(delimiter)

const launch = async (options: {
  run: string | undefined
  github: string | undefined
  fakeMode: string
  realAgents: boolean
  noCredentials: boolean
  failBackendStart: boolean
  demo: boolean
  scenario: string | undefined
  scale: string | undefined
  noBuild: boolean
}) => {
  const github = githubMode(options.github, options.demo)

  if (!isFakeMode(options.fakeMode)) fail(`--fake-mode is one of ${FAKE_MODES.join(", ")}`)

  if (
    options.scenario !== undefined &&
    (!options.demo || !DEMO_SCENARIOS.includes(options.scenario))
  )
    fail("--scenario everyday, empty or permission requires --demo")
  const workspace = options.demo ? workspaceScenario(options.scenario) : undefined

  if (workspace === "permission" && options.failBackendStart)
    fail("The permission scenario needs a working backend")

  if (options.scale !== undefined && workspace !== "everyday")
    fail("--scale needs the everyday demo")

  if (workspace && (options.realAgents || options.noCredentials || options.fakeMode !== "ok"))
    fail("The workspace owns its GitHub, credentials and agents")

  const id = options.run ?? stamped("run")
  const paths = runPaths(id)

  if (existsSync(paths.stateFile)) fail(`run ${id} is already live; stop it or pick another --run`)
  mkdirSync(paths.evidence, { recursive: true })

  const builds = options.noBuild ? currentBuilds(root) : buildApps(root)

  mkdirSync(paths.state)

  let env: NodeJS.ProcessEnv = { ...process.env, GLASS_HOME: paths.home }
  let fake: RunState["fake"]
  let services: RunState["services"]
  let otlp: RunState["otlp"] | undefined
  let helper: ChildProcess | undefined
  let saved = false
  const startup = new AbortController()
  const interrupt = () => startup.abort(new Error("Launch interrupted"))

  const registered = () => {
    saved = true
    process.off("SIGINT", interrupt)
    process.off("SIGTERM", interrupt)
    helper?.send("registered")
    helper?.unref()
  }

  try {
    mkdirSync(paths.home, { recursive: true })
    mkdirSync(paths.userData, { recursive: true })
    process.on("SIGINT", interrupt)
    process.on("SIGTERM", interrupt)

    const prepare = async () => {
      pinServer(root, paths.state, workspace ? "demo" : "ordinary")
      pinDesktop(root, paths.state)

      if (!workspace) return

      const local = await startDemoWorkspace(paths.home, workspace, {
        build: workspaceBuild(paths.state),
        signal: startup.signal,
        logFile: join(paths.evidence, "services.log"),
        persist: true,
        scale: options.scale,
      })

      helper = local.child
      env = local.env
      const pid = local.child.pid
      const githubUrl = env["GLASS_GITHUB_API_URL"]

      if (pid === undefined || githubUrl === undefined)
        throw new Error("the local services started without a pid or GitHub URL")
      services = {
        scenario: workspace,
        scale: options.scale,
        pid,
        port: Number(new URL(githubUrl).port),
      }
      console.log(
        `Scenario ${workspace} with local GitHub and scripted model responses, scale ${options.scale ?? "default"}`,
      )
    }

    const receiver = startHelper(
      "__otlp-receiver",
      [paths.spans],
      join(paths.state, "otlp-receiver-ready.json"),
      paths.otlpLog,
      startup.signal,
    )

    const preparing = prepare()

    try {
      const [tracing] = await Promise.all([receiver, preparing])
      otlp = tracing
    } catch (error) {
      startup.abort()
      const [tracing] = await Promise.allSettled([receiver, preparing])

      if (tracing.status === "fulfilled") otlp = tracing.value
      throw error
    }

    if (workspace && listenerPid(otlp.port) !== otlp.pid)
      throw new Error(`Span receiver stopped during demo preparation. See ${paths.otlpLog}`)

    for (const key of Object.keys(env)) if (key.startsWith("OTEL_")) delete env[key]
    env["OTEL_TRACES_EXPORTER"] = "otlp"
    env["OTEL_EXPORTER_OTLP_ENDPOINT"] = `http://127.0.0.1:${otlp.port}`
    env["OTEL_BSP_SCHEDULE_DELAY"] = String(SPAN_EXPORT_DELAY_MS)

    const agentsOff = !options.realAgents && !options.demo

    if (!options.demo) {
      writeAgentCommands(
        join(paths.home, ".project-glass"),
        agentsOff
          ? {
              "claude-code": join(paths.state, "claude-disabled"),
              pi: join(paths.state, "pi-disabled"),
              codex: join(paths.state, "codex-disabled"),
            }
          : undefined,
      )
    }

    if (agentsOff) {
      console.log("Agents: off, so no model charges. Use --demo for local fakes.")
    }

    if (!options.demo && github === "fake") {
      writeFileSync(paths.fakeModeFile, options.fakeMode)
      fake = await startHelper(
        "__fake-github",
        [paths.fakeModeFile],
        join(paths.state, "fake-github-ready.json"),
        join(paths.state, "fake-github.log"),
      )
      env["GLASS_GITHUB_API_URL"] = `http://127.0.0.1:${fake.port}`
      env["GH_TOKEN"] = VIEWER.token
      delete env["GITHUB_TOKEN"]
    }

    if (options.noCredentials) {
      delete env["GH_TOKEN"]
      delete env["GITHUB_TOKEN"]
      env["PATH"] = withoutGhOnPath(env["PATH"] ?? env["Path"] ?? "")
      delete env["Path"]
    }

    env["VERIFY_GLASS_FOLDER_PICK"] = paths.folderPick

    if (options.failBackendStart) {
      const fault = join(import.meta.dirname, "fail-backend-start.cjs").replaceAll("\\", "/")
      env["NODE_OPTIONS"] = `${env["NODE_OPTIONS"] ?? ""} --require ${JSON.stringify(fault)}`.trim()
    }

    const inherited: NodeJS.ProcessEnv = workspace ? {} : process.env

    const run: GlassLaunch = {
      id,
      github: workspace ? "fake" : github,
      services,
      fake,
      otlp,
      builds,
      realAgents: options.realAgents,
      envChanges: Object.fromEntries(
        [...new Set([...Object.keys(env), ...Object.keys(inherited)])].flatMap((key) =>
          env[key] === inherited[key] ? [] : [[key, env[key] ?? null]],
        ),
      ),
    }

    return await startGlass(run, options.failBackendStart, {
      signal: startup.signal,
      registered,
      seed: workspace !== "empty" && !options.failBackendStart ? helper : undefined,
    })
  } catch (error) {
    if (!saved) {
      if (helper?.pid) killTree(helper.pid)

      if (fake !== undefined) killTree(fake.pid)

      if (otlp !== undefined) killTree(otlp.pid)
      await removeGlassHome(paths.home)
      await removeFolder(paths.state)
    }

    throw error
  } finally {
    if (helper?.connected) helper.disconnect()
  }
}

type GlassLaunch = Omit<RunState, "cdpPort" | "launchedAt" | "backendUrl">

const glassEnv = (state: GlassLaunch) => {
  const env: NodeJS.ProcessEnv = state.services ? {} : { ...process.env }

  for (const [key, value] of Object.entries(state.envChanges)) {
    if (value === null) delete env[key]
    else env[key] = value
  }

  env["GLASS_HOME"] = runPaths(state.id).home
  delete env["GLASS_AGENT_HOST_BUNDLE"]
  delete env["VITE_DEV_SERVER_URL"]
  delete env["ELECTRON_RUN_AS_NODE"]

  return env
}

const spawnGlass = (id: string, env: NodeJS.ProcessEnv, args: Array<string> = []) => {
  const paths = runPaths(id)
  const electron: string = createRequire(join(desktopDir, "package.json"))("electron")

  const preloads = []

  if (env["VERIFY_GLASS_FOLDER_PICK"]) preloads.push(join(import.meta.dirname, "folder-pick.cjs"))

  if (env["GLASS_DEMO_WINDOW"]) preloads.push(demoWindowPreload)

  const baseArgs = electronArgs(join(paths.state, "apps/desktop"), {
    userData: paths.userData,
    preloads,
  })

  return startDetached(electron, [...baseArgs, ...args], env, paths.electronLog)
}

const startGlass = async (
  state: GlassLaunch,
  failBackendStart = false,
  startup?: { signal: AbortSignal; registered: () => void; seed: ChildProcess | undefined },
) => {
  const { id } = state
  const paths = runPaths(id)

  if (state.services && listenerPid(state.services.port) !== state.services.pid)
    throw new Error("Local services stopped. Stop this run and start a new one.")

  const env = glassEnv(state)
  const cdpPort = await freePort()
  startup?.signal.throwIfAborted()

  const visible =
    state.services && !failBackendStart
      ? configureDemoWindow(paths.home, env, {
          scenario: startup?.seed ? state.services.scenario : undefined,
        })
      : undefined

  rmSync(`${paths.folderPick}.quit`, { force: true })
  const launchedAt = Date.now()

  const { child, pid: launchedPid } = spawnGlass(id, env, [`--remote-debugging-port=${cdpPort}`])

  const run: RunState = { ...state, cdpPort, launchedAt, backendUrl: undefined }

  try {
    saveRun(run)
  } catch (error) {
    killTree(launchedPid)
    throw error
  }

  startup?.registered()

  const backendFailed = (reason: string) =>
    fail(`${reason}; see ${paths.backendLog}, then run \`stop --run ${id}\``)

  const electronExited = () => {
    console.error(readFileSync(paths.electronLog, "utf8").split("\n").slice(-30).join("\n"))

    return fail(
      `Electron exited during startup; see ${paths.electronLog}, then run \`stop --run ${id}\` to clean up`,
    )
  }

  const deadline = Date.now() + 60_000

  while (Date.now() < deadline) {
    if (!isAlive(launchedPid)) return electronExited()
    const page = await tryOpenWindow(run)

    if (page) {
      const { endpoint, failure } = await backendState(page, 5000)
      page.close()

      if (folderPickerPid(paths.folderPick) !== launchedPid) {
        return fail(
          `Glass's folder picker could not be replaced, so "Choose folder…" would open a native dialog; see ${paths.electronLog}, then run \`stop --run ${id}\``,
        )
      }

      if (failure) {
        if (failBackendStart) {
          console.log(`Ready: run ${id} (CDP port ${cdpPort}, backend failed to start as asked)`)

          return console.log(`Evidence goes to ${paths.evidence}`)
        }

        return backendFailed(`the backend failed (${failure.kind}): ${failure.message}`)
      }

      if (endpoint && (await backendHealthy(endpoint))) {
        run.backendUrl = endpoint.url
        saveRun(run)

        if (startup?.seed)
          await sendEndpoint(startup.seed, endpoint).catch((error: Error) =>
            fail(`Couldn't start seeding (${error.message}); run \`stop --run ${id}\``),
          )

        if (visible) {
          if (!isAlive(launchedPid)) return electronExited()
          const exited = new Promise((exit) => child.once("exit", exit)).then(electronExited)
          await Promise.race([
            visible().catch((error: Error) => backendFailed(error.message)),
            exited,
          ])

          if (!(await backendHealthy(endpoint)))
            backendFailed("The backend stopped before showing the demo Dashboard")
        }

        console.log(`Ready: run ${id} (CDP port ${cdpPort}, backend ${endpoint.url})`)

        return console.log(`Evidence goes to ${paths.evidence}`)
      }
    }

    await sleep(100)
  }

  return fail(`Glass did not become ready in 60s; see ${paths.electronLog}`)
}

const quitOnly = async (run: RunState) => {
  const { quit } = await quitGlass(run)

  return quit ? console.log("Glass quit") : fail("Glass did not quit")
}

const launchAgain = async (run: RunState) => {
  const env = glassEnv(run)
  delete env["VERIFY_GLASS_FOLDER_PICK"]
  const { pid } = spawnGlass(run.id, env)
  const deadline = Date.now() + 15_000

  while (isAlive(pid) && Date.now() < deadline) await sleep(100)

  if (isAlive(pid)) {
    killTree(pid)
    fail(`A second copy of Glass kept running (pid ${pid}), so it was killed`)
  }

  while (Date.now() < deadline) {
    const page = await tryOpenWindow(run)

    if (page) {
      page.close()

      return console.log(`Second copy (pid ${pid}) exited; the running Glass has its window open`)
    }

    await sleep(100)
  }

  return fail(`Second copy (pid ${pid}) exited, but the running Glass opened no window`)
}

const relaunch = async (run: RunState) => {
  await quitOnly(run)

  return startGlass(run)
}

const doctor = async (run: RunState) => {
  let ok = true

  const check = (pass: boolean, label: string, detail = "") => {
    ok &&= pass
    console.log(`${pass ? "OK  " : "FAIL"} ${label}${detail ? `: ${detail}` : ""}`)
  }

  console.log(`Run ${run.id} (backend: real, github: ${run.github})`)
  console.log(`Agents: ${run.services ? "local fakes" : run.realAgents ? "real" : "off"}`)

  if (run.services) {
    const { home } = runPaths(run.id)
    const { offline, held } = demoControls(home)
    check(
      listenerPid(run.services.port) === run.services.pid,
      `${run.services.scenario} demo services`,
      `GitHub API ${offline.active() ? "offline" : "online"}, model responses ${held.active() ? "held" : "running"}`,
    )

    if (run.services.scenario !== "empty") {
      const seeding = seedingState(home)
      check(
        seeding !== "failed",
        "Live Threads",
        seeding === "failed" ? "seeding failed; run seeded for the error" : seeding,
      )
    }
  }

  const pid = glassPid(run)
  check(pid !== undefined, "Electron process", `pid ${pid ?? "none"}`)

  const version = await cdpJson(
    `http://127.0.0.1:${run.cdpPort}/json/version`,
    Schema.Struct({ "User-Agent": Schema.String }),
  ).catch(() => undefined)

  const electronVersion = version?.["User-Agent"].match(/Electron\/(\S+)/)?.[1]
  check(
    electronVersion !== undefined,
    "CDP port is our Electron",
    `${run.cdpPort} ${electronVersion ?? ""}`,
  )
  const page = await tryOpenWindow(run)
  check(page !== undefined, "Window shows the built renderer", RENDERER_URL)

  if (page) {
    const answers = await page.evaluate("true", Schema.Boolean, 5000).catch(() => false)
    check(answers, "Window answers", answers ? "" : "its renderer crashed or hung; run relaunch")

    if (answers) {
      const { endpoint, failure } = await backendState(page)
      check(
        endpoint !== undefined && (await backendHealthy(endpoint)),
        "Backend health",
        failure ? `failed (${failure.kind}): ${failure.message}` : (endpoint?.url ?? "not up"),
      )
    }

    page.close()
  }

  check(
    pid !== undefined && folderPickerPid(runPaths(run.id).folderPick) === pid,
    "Folder picker answers choose-folder",
  )
  check(isAlive(run.otlp.pid), "Span receiver", `port ${run.otlp.port}`)

  if (run.fake !== undefined) {
    check(
      isAlive(run.fake.pid),
      "Fake GitHub",
      `port ${run.fake.port}, mode ${readFileSync(runPaths(run.id).fakeModeFile, "utf8")}`,
    )
  }

  checkBuilds(root, run.builds, check)

  if (!ok) fail("a check failed")
}

const glassRunning = (run: RunState) => portIsOpen(run.cdpPort)

const quitGlass = async (run: RunState) => {
  const deadline = Date.now() + 15_000
  let backendUrl = run.backendUrl
  const quitFile = `${runPaths(run.id).folderPick}.quit`
  let goneSince: number | undefined
  let closingPid: number | undefined

  while (Date.now() < deadline) {
    const page = await tryOpenWindow(run)

    if (page) {
      const { endpoint } = await backendState(page)
      backendUrl = endpoint?.url ?? backendUrl
      page.close()
    }

    await requestQuit(run).catch(() => undefined)

    if (await glassRunning(run)) goneSince = undefined
    else {
      if (!closingPid && existsSync(quitFile)) closingPid = Number(readFileSync(quitFile, "utf8"))

      if (closingPid ? !isAlive(closingPid) : Date.now() - (goneSince ??= Date.now()) >= 2000)
        return { quit: true, backendUrl }
    }

    await sleep(200)
  }

  if (closingPid && isAlive(closingPid))
    fail(`Electron is still exiting (pid ${closingPid}); run state kept`)

  return { quit: false, backendUrl }
}

const stopService = (service: { readonly pid: number; readonly port: number } | undefined) => {
  if (service && listenerPid(service.port) === service.pid) killTree(service.pid)
}

const stop = async (run: RunState, logs = runPaths(run.id).evidence) => {
  const paths = runPaths(run.id)
  const { quit, backendUrl } = await quitGlass(run)

  if (!quit) {
    console.log("Electron did not quit; killing its process tree")
    const pid = glassPid(run)

    if (pid !== undefined) killTree(pid)
    await sleep(1000)

    if (await glassRunning(run)) fail(`Glass is still running (pid ${pid}); run state kept`)
  }

  stopService(run.fake)
  await stopAgentHost(paths.home)

  stopService(run.services)

  if (backendUrl) {
    const port = Number(new URL(backendUrl).port)

    for (let attempt = 0; attempt < 50 && (await portIsOpen(port)); attempt++) await sleep(100)
    const open = await portIsOpen(port)

    if (open && run.services)
      fail(`Backend port ${port} is still open. Run state kept. Retry stop --run ${run.id}`)
    console.log(`Backend port ${port}: ${open ? "STILL OPEN" : "closed"}`)
  }

  mkdirSync(logs, { recursive: true })

  for (const log of [paths.electronLog, paths.backendLog, join(paths.state, "fake-github.log")]) {
    if (existsSync(log)) copyFileSync(log, join(logs, basename(log)))
  }

  stopService(run.otlp)
  await removeFolder(paths.state)
  console.log(`Stopped run ${run.id}. Evidence kept in ${paths.evidence}`)
}

const waitFor = async (
  run: RunState,
  pane: boolean,
  timeout: number,
  check: (page: Cdp) => Promise<{ readonly found: boolean; readonly missing: string }>,
) => {
  if (!Number.isFinite(timeout) || timeout <= 0) fail("--timeout is a positive number of ms")
  const deadline = Date.now() + timeout
  let missing = pane ? "no page is open in a Browser pane" : "no Glass window"
  let page: Cdp | undefined

  try {
    while (Date.now() < deadline) {
      try {
        page ??= await (pane ? tryOpenPane(run) : tryOpenWindow(run))

        if (page) {
          const result = await check(page)

          if (result.found) return
          missing = result.missing
        }
      } catch {
        page?.close()
        page = undefined
      }

      await sleep(100)
    }
  } finally {
    page?.close()
  }

  fail(`${missing} (waited ${timeout}ms)`)
}

const showsText = async (page: Cdp, text: string) =>
  (await page.evaluate("document.body.innerText", Schema.String)).includes(text) ||
  (await axTree(page)).some(
    (node) => !node.ignored && node.role?.value === "StaticText" && node.name?.value.includes(text),
  )

const trace = (run: RunState, seconds: number, out: string | undefined) => {
  if (!Number.isFinite(seconds) || seconds <= 0) fail("--seconds is a positive number")
  const spansFile = runPaths(run.id).spans
  const outFile = join(evidenceDir(run.id), `${out ?? stamped("trace")}.jsonl`)

  if (resolve(outFile).toLowerCase() === resolve(spansFile).toLowerCase())
    fail("--out would overwrite the run's evidence/spans.jsonl")

  return record({ spansFile, outFile, seconds })
}

const saveSnapshot = async (run: RunState, page: Cdp, name: string) => {
  const tree = formatAxTree(await axTree(page))
  const file = join(evidenceDir(run.id), `${name}.aria.txt`)
  writeFileSync(file, `${tree}\n`)

  return { tree, file }
}

const saveScreenshot = async (run: RunState, page: Cdp, name: string) => {
  const { data } = await page.send(
    "Page.captureScreenshot",
    Schema.Struct({ data: Schema.String }),
    { format: "png" },
  )

  const file = join(evidenceDir(run.id), `${name}.png`)
  writeFileSync(file, Buffer.from(data, "base64"))

  return file
}

const captureFailure = async (run: RunState) => {
  const page = await tryOpenWindow(run)

  if (!page) return ["no Glass window to capture"]
  const name = stamped("failed-step")

  const captures = await Promise.allSettled([
    saveScreenshot(run, page, name),
    saveSnapshot(run, page, name).then(({ file }) => file),
  ])

  page.close()

  return captures.map((capture) =>
    capture.status === "fulfilled" ? capture.value : `capture failed: ${capture.reason}`,
  )
}

interface MemoryOptions {
  readonly page: Cdp
  readonly pid: number | undefined
  readonly evidence: string
  readonly samples: string
  readonly interval: string
  readonly dwell: string
  readonly sweep: boolean
  readonly gc: boolean
  readonly out?: string | undefined
}

const sampleMemory = async ({ page, pid, evidence, ...options }: MemoryOptions) => {
  const samples = Number(options.samples)
  const interval = Number(options.interval)
  const dwell = Number(options.dwell)

  if (!Number.isInteger(samples) || samples < 1) fail("--samples is a positive integer")

  if (!Number.isFinite(interval) || interval < 0) fail("--interval is milliseconds")

  if (options.sweep && (!Number.isInteger(dwell) || dwell < 1))
    fail("--dwell is a positive integer")
  const name = options.out ?? stamped("memory")
  const file = join(evidence, `${name}.jsonl`)
  writeFileSync(file, "")
  const sampler = await startSampler(page, pid)
  const started = Date.now()
  const collected: Array<MemorySample> = []
  let seq = 0

  const takeSample = async (label?: string) => {
    if (options.gc) await page.send("HeapProfiler.collectGarbage", Schema.Struct({}))
    const sample = await sampler.sample(++seq, label)
    collected.push(sample)
    writeFileSync(file, `${JSON.stringify(sample)}\n`, { flag: "a" })
    process.stdout.write(".")
  }

  try {
    if (options.sweep) {
      const areas = ["Dashboard", "Reviews", "To-dos", "Threads", "Activity", "Settings"]

      for (const [index, area] of [...areas, "Dashboard"].entries()) {
        const label = index === areas.length ? "Dashboard again" : area
        await jsClick(page, `nav a[aria-label="${area}"]`)
        console.log(`\n${label}: settling`)
        await sleep(2000)

        for (let taken = 0; taken < dwell; taken++) {
          if (taken > 0) await sleep(interval)
          await takeSample(label)
        }
      }
    } else {
      for (let taken = 1; taken <= samples; taken++) {
        const wait = started + (taken - 1) * interval - Date.now()

        if (wait > 0) await sleep(wait)
        await takeSample()
      }
    }
  } finally {
    sampler.close()
  }

  process.stdout.write("\n")

  return console.log(
    options.sweep
      ? formatAreas(collected, file, Date.now() - started)
      : formatSummary(collected, file, Date.now() - started),
  )
}

const inspectHeap = async (page: Cdp, evidence: string, out: string | undefined) => {
  const snapshot = await takeHeapSnapshot(page)

  if (out !== undefined) {
    const file = join(evidence, `${out}.heapsnapshot`)
    writeFileSync(file, snapshot, { mode: 0o600 })
    console.log(`Kept ${file}. Delete it when you are done.\n`)
  }

  console.log(summarizeHeap(snapshot))
}

const openDevWindow = async (port: string | undefined) => {
  const running = devWindows()
  const windows = port === undefined ? running : running.filter((dev) => dev.port === Number(port))

  if (windows.length > 1)
    fail(
      `several dev windows; pass --port <n>\n${windows.map((dev) => `  ${dev.port}  ${dev.command}`).join("\n")}`,
    )

  const dev =
    windows[0] ?? fail("no dev window with a debugging port; restart pnpm dev on current code")

  const target =
    (await listTargets(dev.port)).find(
      ({ type, url }) => type === "page" && url.startsWith("http://127.0.0.1:"),
    ) ?? fail(`pid ${dev.pid} has no Glass window`)

  return {
    pid: dev.pid,
    page: await Cdp.open(target.webSocketDebuggerUrl),
    evidence: evidenceDir("dev"),
  }
}

const openRunWindow = async (run: RunState) => ({
  pid: glassPid(run),
  page: await openWindow(run),
  evidence: evidenceDir(run.id),
})

const main = async (args: Array<string>): Promise<void> => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      run: { type: "string" },
      github: { type: "string" },
      "fake-mode": { type: "string", default: "ok" },
      "real-agents": { type: "boolean", default: false },
      "no-credentials": { type: "boolean", default: false },
      "fail-backend-start": { type: "boolean", default: false },
      "no-build": { type: "boolean", default: false },
      cancel: { type: "boolean", default: false },
      demo: { type: "boolean", default: false },
      scenario: { type: "string" },
      key: { type: "string" },
      meta: { type: "boolean", default: false },
      shift: { type: "boolean", default: false },
      pane: { type: "boolean", default: false },
      dev: { type: "boolean", default: false },
      port: { type: "string" },
      times: { type: "string", default: "1" },
      role: { type: "string" },
      selector: { type: "string" },
      name: { type: "string" },
      text: { type: "string" },
      timeout: { type: "string", default: "15000" },
      samples: { type: "string", default: "30" },
      interval: { type: "string", default: "1000" },
      sweep: { type: "boolean", default: false },
      dwell: { type: "string", default: "4" },
      gc: { type: "boolean", default: false },
      seconds: { type: "string", default: "30" },
      invalidations: { type: "boolean", default: false },
      scale: { type: "string" },
      launches: { type: "string", default: "8" },
      repeats: { type: "string", default: "2" },
      rounds: { type: "string", default: "3" },
      out: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      "base-sha": { type: "string" },
      runner: { type: "string", default: "local" },
      until: { type: "string" },
      by: { type: "string" },
      x: { type: "string" },
      y: { type: "string" },
    },
  })

  const [command, arg] = positionals

  const count = (option: "launches" | "repeats" | "rounds" | "times") => {
    const value = Number(values[option])

    return Number.isInteger(value) && value > 0 ? value : fail(`--${option} is a positive integer`)
  }

  const readsMemory = command === "memory" || command === "heap"

  if (values.dev && (!readsMemory || values.sweep))
    fail("--dev only reads: use it with heap, or memory without --sweep")

  if (values.dev ? values.run !== undefined : values.port !== undefined)
    fail("choose a dev window with --dev and --port, or a run with --run")

  switch (command) {
    case "__fake-github":
      return serveFakeGitHub(
        arg ?? fail("missing mode file"),
        positionals[2] ?? fail("missing ready file"),
      )
    case "__otlp-receiver":
      return serveOtlpReceiver(
        arg ?? fail("missing spans file"),
        positionals[2] ?? fail("missing ready file"),
      )
    case "launch":
      return launch({
        github: values.github,
        fakeMode: values["fake-mode"],
        realAgents: values["real-agents"],
        noCredentials: values["no-credentials"],
        failBackendStart: values["fail-backend-start"],
        demo: values.demo,
        scenario: values.scenario,
        scale: values.scale,
        noBuild: values["no-build"],
        run: values.run,
      })
    case "list":
      return console.log(liveRuns().join("\n") || "(no live runs)")
    case "ps":
      return listProcesses()
    case "baseline":
      return baseline({
        scale: values.scale,
        launches: count("launches"),
        repeats: count("repeats"),
        noBuild: values["no-build"],
        out: values.out,
      })
    case "dev-baseline":
      return devBaseline({ rounds: count("rounds"), scale: values.scale, out: values.out })
    case "bench":
      return bench({
        base: resolve(values.base ?? fail("bench needs --base")),
        head: resolve(values.head ?? fail("bench needs --head")),
        baseSha: values["base-sha"],
        runner: values.runner,
        out: resolve(values.out ?? join(root, ".verify", stamped("bench"))),
      })
    case "compare":
      return compare(
        arg ?? fail("compare needs two summaries"),
        positionals[2] ?? fail("compare needs two summaries"),
      )
    case undefined:
    case "help":
      return console.log(USAGE)
  }

  if (values.pane && !PANE_COMMANDS.includes(command))
    fail(`--pane works with ${PANE_COMMANDS.join(", ")}`)

  if (readsMemory) {
    const target = await (values.dev
      ? openDevWindow(values.port)
      : openRunWindow(loadRun(values.run)))

    try {
      return await (command === "heap"
        ? inspectHeap(target.page, target.evidence, values.out)
        : sampleMemory({ ...target, ...values }))
    } finally {
      target.page.close()
    }
  }

  const run = loadRun(values.run)

  const liveDemoControls = () => {
    if (!run.services) return undefined

    if (listenerPid(run.services.port) !== run.services.pid) fail("Local demo services stopped")

    return demoControls(runPaths(run.id).home)
  }

  switch (command) {
    case "doctor":
      return doctor(run)
    case "stop":
      return stop(run)
    case "reset": {
      const services = run.services ?? fail("reset requires a demo launched with --demo")

      if (values.scenario !== undefined || values.scale !== undefined)
        fail("reset keeps the same scenario and scale. Launch a new run to change them")
      await stop(run, join(runPaths(run.id).evidence, `before-reset-${run.launchedAt}`))

      return launch({
        run: run.id,
        demo: true,
        scenario: services.scenario,
        scale: services.scale,
        noBuild: true,
        github: undefined,
        fakeMode: "ok",
        realAgents: false,
        noCredentials: false,
        failBackendStart: false,
      })
    }

    case "relaunch":
      return relaunch(run)
    case "quit":
      return quitOnly(run)
    case "launch-again":
      return launchAgain(run)
    case "run": {
      const source = arg ?? fail("run needs a file of steps, or - to read them from stdin")

      return runSteps(
        readFileSync(source === "-" ? 0 : source, "utf8"),
        (step) => main([...step, "--run", run.id]),
        () => captureFailure(run),
      )
    }

    case "seeded": {
      const services = run.services ?? fail("seeded requires a demo launched with --demo")

      if (services.scenario === "empty") fail("The empty scenario seeds no live Threads")

      if (run.backendUrl === undefined) fail("The backend never started, so nothing was seeded")

      if (listenerPid(services.port) !== services.pid) fail("Local demo services stopped")

      return console.log(
        await demoSeeded(runPaths(run.id).home).catch((error: Error) => fail(error.message)),
      )
    }

    case "choose-folder":
      return console.log(setFolderPick(runPaths(run.id).folderPick, arg, values.cancel))
    case "fake-model": {
      const { held } = liveDemoControls() ?? fail("fake-model requires a demo launched with --demo")

      if (arg !== "hold" && arg !== "release") fail("Use fake-model hold or release")
      held.set(arg === "hold")

      return console.log(`Demo model responses: ${arg}`)
    }

    case "fake-github": {
      const demo = liveDemoControls()

      if (demo) {
        if (arg === "comment") {
          demo.comment.queue()

          return console.log(
            "Queued a comment on Rate-limit the public API for the next online GraphQL request",
          )
        }

        if (arg !== "ok" && arg !== "down") fail("Demo GitHub supports ok, down or comment")
        demo.offline.set(arg === "down")

        return console.log(`Demo GitHub API: ${arg}`)
      }

      if (run.github !== "fake") fail("this run uses real GitHub; launch with --github fake")

      if (!isFakeMode(arg)) return fail(`mode is one of ${FAKE_MODES.join(", ")}`)
      writeFileSync(runPaths(run.id).fakeModeFile, arg)

      return console.log(`Fake GitHub now answers: ${arg}`)
    }
  }

  if (command === "trace") return trace(run, Number(values.seconds), values.out)

  if (command === "wait") {
    const { role, name, text } = values
    const timeout = Number(values.timeout)

    if (role && name) {
      await waitFor(run, values.pane, timeout, async (page) => {
        const { id, missing } = await lookUp(page, role, name)

        return { found: id !== undefined, missing }
      })

      return console.log(`Found ${role} "${name}"`)
    }

    if (role || name || !text) return fail("wait needs --text, or --role and --name")
    await waitFor(run, values.pane, timeout, async (page) => ({
      found: await showsText(page, text),
      missing: `"${text}" did not appear`,
    }))

    return console.log(`Found "${text}"`)
  }

  const page = await (values.pane ? openPane(run) : openWindow(run))

  try {
    switch (command) {
      case "kill-backend": {
        const { endpoint } = await backendState(page)
        const port = Number(new URL(endpoint?.url ?? fail("the backend is not up")).port)
        const pid = listenerPid(port) ?? fail(`nothing is listening on backend port ${port}`)
        process.kill(pid, "SIGKILL")

        return console.log(`Killed backend pid ${pid} (port ${port})`)
      }

      case "close-window":
        page.fire("Page.close")

        return console.log("Closed the window")
      case "text":
        return console.log(await page.evaluate("document.body.innerText", Schema.String))
      case "scroll": {
        const by = Number(values.by)

        if (!Number.isFinite(by) || by === 0) fail("scroll needs --by <pixels>")
        const x = Number(values.x ?? 800)
        const y = Number(values.y ?? 400)
        await page.send("Input.dispatchMouseEvent", EmptyResponse, {
          type: "mouseWheel",
          x,
          y,
          deltaX: 0,
          deltaY: by,
        })

        return console.log(`Scrolled by ${by}px at ${x},${y}`)
      }

      case "snapshot": {
        if (!arg) return fail("snapshot needs a name")

        return console.log((await saveSnapshot(run, page, arg)).tree)
      }

      case "screenshot": {
        if (!arg) return fail("screenshot needs a name")

        return console.log(await saveScreenshot(run, page, arg))
      }

      case "click": {
        const { role, name } = values

        if (!role || !name) return fail("click needs --role and --name")
        await clickElement(page, role, name, count("times"))

        return console.log(`Clicked ${role} "${name}"`)
      }

      case "hover": {
        const { role, name } = values

        if (!role || !name) return fail("hover needs --role and --name")
        await page.send("Input.dispatchMouseEvent", EmptyResponse, {
          type: "mouseMoved",
          x: 0,
          y: 0,
        })
        await hoverElement(page, role, name)

        return console.log(`Hovering ${role} "${name}"`)
      }

      case "js-click": {
        const { selector, text, until } = values

        if (!selector) return fail("js-click needs --selector")

        return console.log(await jsClick(page, selector, text, until))
      }

      case "profile": {
        const seconds = Number(values.seconds)

        if (!Number.isFinite(seconds) || seconds <= 0) fail("--seconds is a positive number")

        return await profile({
          page,
          seconds,
          invalidations: values.invalidations,
          outBase: join(evidenceDir(run.id), values.out ?? stamped("profile")),
          rendererDir: join(runPaths(run.id).state, "apps/desktop/dist/renderer"),
        })
      }

      case "type": {
        const { role, name, text } = values

        if (!role || !name || text === undefined)
          return fail("type needs --role, --name and --text")
        await clickElement(page, role, name)
        await page.send("Input.dispatchKeyEvent", EmptyResponse, {
          type: "keyDown",
          key: "a",
          code: "KeyA",
          modifiers: 2,
          commands: ["selectAll"],
        })
        await page.send("Input.dispatchKeyEvent", EmptyResponse, {
          type: "keyUp",
          key: "a",
          code: "KeyA",
        })
        await page.send("Input.insertText", EmptyResponse, { text })

        return console.log(`Typed into ${role} "${name}"`)
      }

      case "paste-image": {
        const file = resolve(arg ?? fail("paste-image needs an image file"))

        if (!existsSync(file)) fail(`no file at ${file}`)

        if (!(await pasteImage(page, file)))
          fail(`the focused element didn't take ${file}; click a field that takes images first`)

        return console.log(`Pasted ${file}`)
      }

      case "press": {
        const { key, meta, shift } = values

        if (!key) fail("press needs --key")
        const pressed = { key, code: key, modifiers: (meta ? 4 : 0) | (shift ? 8 : 0) }

        const down =
          key === "Enter"
            ? { type: "keyDown", ...pressed, windowsVirtualKeyCode: 13, text: "\r" }
            : { type: "rawKeyDown", ...pressed }

        await page.send("Input.dispatchKeyEvent", EmptyResponse, down)
        await page.send("Input.dispatchKeyEvent", EmptyResponse, { type: "keyUp", ...pressed })

        return console.log(`Pressed ${meta ? "⌘" : ""}${shift ? "⇧" : ""}${key}`)
      }

      default:
        return fail(`unknown command ${command}\n\n${USAGE}`)
    }
  } finally {
    page.close()
  }
}

await main(process.argv.slice(2)).catch((error) => {
  console.error(`glass-verify: ${Predicate.isError(error) ? error.message : String(error)}`)
  process.exit(1)
})
