import {
  BACKEND_ENDPOINT_CHANNEL,
  BACKEND_FAILURE_CHANNEL,
  type BackendEndpoint,
  BRING_TO_FRONT_CHANNEL,
  CHOOSE_FOLDER_CHANNEL,
  type BackendFailure,
  DISCARD_DOGFOOD_REPORT_CHANNEL,
  type DogfoodReportDetails,
  type DogfoodReportRecorded,
  FINISH_DOGFOOD_REPORT_CHANNEL,
  OPEN_FILE_CHANNEL,
  opensInDefaultApp,
  RECORD_DOGFOOD_REPORT_CHANNEL,
  RELAUNCH_CHANNEL,
  RESOURCE_USAGE_CHANNEL,
  SET_APPEARANCE_CHANNEL,
  SHOW_IN_FOLDER_CHANNEL,
  TEST_COPY_ARGUMENT,
  THREAD_FILE_SCHEME,
  VISUALIZATION_SCHEME,
  type Appearance,
} from "@glass/contracts/desktop"
import type { Theme } from "@glass/contracts"
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  nativeTheme,
  net,
  protocol,
  shell,
  Tray,
} from "electron"
import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { keepVisualizationsOffThisDevice, setUpBrowserPanes } from "./browserPanes"
import { dogfoodReportWriter } from "./dogfoodReports"
import { readResourceUsage } from "./resourceUsage"
import { isTestCopy } from "./testCopy"

const devServerUrl = process.env["VITE_DEV_SERVER_URL"]

const APP_SCHEME = "glass"

const APP_ORIGIN = `${APP_SCHEME}://app`

const rendererOrigin = devServerUrl === undefined ? APP_ORIGIN : new URL(devServerUrl).origin

const runsInTray = process.platform === "win32" && devServerUrl === undefined

const testCopy = isTestCopy(process.env["GLASS_HOME"])

const windowTitle = testCopy ? "Glass (test)" : "Glass"

const icon = join(
  __dirname,
  "../../build",
  `icon${testCopy ? "-test" : ""}${process.platform === "darwin" ? "-mac" : ""}.png`,
)

const ownIcon = app.isPackaged && !testCopy ? undefined : icon

// WARNING: Windows groups windows of one electron.exe under one icon, so a test copy needs its own ID.
if (testCopy) app.setAppUserModelId("dev.kevindang.glass.test")

const resources = app.isPackaged
  ? {
      server: join(process.resourcesPath, "server", "bin.mjs"),
      renderer: join(process.resourcesPath, "renderer"),
    }
  : {
      server: join(
        __dirname,
        "../../../server",
        devServerUrl === undefined ? "dist" : "dist-dev",
        "bin.mjs",
      ),
      renderer: join(__dirname, "../renderer"),
    }

const STYLES_FOR_INLINE_DIFFS = "style-src 'self' 'unsafe-inline'"

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  STYLES_FOR_INLINE_DIFFS,
  "img-src 'self' data: https://github.com https://*.githubusercontent.com",
  "media-src http://127.0.0.1:* https://github.com https://*.githubusercontent.com",
  "connect-src ws://127.0.0.1:*",
  `frame-src ${VISUALIZATION_SCHEME}:`,
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ")

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  {
    scheme: THREAD_FILE_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  { scheme: VISUALIZATION_SCHEME, privileges: { standard: true, secure: true } },
])

const serveRenderer = () =>
  protocol.handle(APP_SCHEME, async (request) => {
    const filePath = join(resources.renderer, decodeURIComponent(new URL(request.url).pathname))

    if (relative(resources.renderer, filePath).startsWith("..")) {
      return new Response("Not found", { status: 404 })
    }

    const response = await net.fetch(pathToFileURL(filePath).toString())
    const headers = new Headers(response.headers)
    headers.set("content-security-policy", CONTENT_SECURITY_POLICY)

    return new Response(response.body, { status: response.status, headers })
  })

const openInBrowser = (url: string) => {
  const scheme = new URL(url).protocol

  if (scheme === "https:" || scheme === "http:") void shell.openExternal(url)
}

const openFile = async (file: string) => {
  const opened = opensInDefaultApp(file) && (await shell.openPath(file)) === ""

  if (!opened) shell.showItemInFolder(file)
}

let theme: Theme = "glass"

const titleBarColors = {
  glass: {
    light: { chrome: "#f5f5f5", symbolColor: "#0a0a0a" },
    dark: { chrome: "#050505", symbolColor: "#fafafa" },
  },
  charcoal: {
    light: { chrome: "#eaeaea", symbolColor: "#2b2b2b" },
    dark: { chrome: "#0b0b0b", symbolColor: "#cecece" },
  },
  catppuccin: {
    light: { chrome: "#dce0e8", symbolColor: "#4c4f69" },
    dark: { chrome: "#11111b", symbolColor: "#cdd6f4" },
  },
  linear: {
    light: { chrome: "#f3f3f5", symbolColor: "#282a30" },
    dark: { chrome: "#000000", symbolColor: "#f7f8f8" },
  },
  vercel: {
    light: { chrome: "#f0f0f0", symbolColor: "#171717" },
    dark: { chrome: "#000000", symbolColor: "#ededed" },
  },
} satisfies Record<Theme, Record<"light" | "dark", { chrome: string; symbolColor: string }>>

const titleBarOverlay = () => {
  const colors = titleBarColors[theme][nativeTheme.shouldUseDarkColors ? "dark" : "light"]

  return { color: colors.chrome, symbolColor: colors.symbolColor, height: 44 }
}

const updateWindowTheme = (window: Electron.BrowserWindow) => {
  const overlay = titleBarOverlay()
  window.setBackgroundColor(overlay.color)

  if (process.platform !== "darwin") window.setTitleBarOverlay(overlay)
}

const glassHome = process.env["GLASS_HOME"] || homedir()

const dataDirectory = join(glassHome, ".project-glass")

const logFile = join(dataDirectory, "backend.log")

const dogfoodReports = dogfoodReportWriter(join(dataDirectory, "dogfood-reports"))

const glassCommit = () =>
  new Promise<string>((resolve) =>
    execFile("git", ["describe", "--always", "--dirty"], { cwd: app.getAppPath() }, (error, out) =>
      resolve(error === null ? out.trim() : "unknown"),
    ),
  )

const recordDogfoodReportOf = async (
  window: Electron.BrowserWindow,
): Promise<DogfoodReportRecorded> => {
  const now = new Date()
  const [image, commit] = await Promise.all([window.webContents.capturePage(), glassCommit()])

  const id = await dogfoodReports.record({
    screenshot: image.toPNG(),
    backendLogPath: logFile,
    settingsPath: join(dataDirectory, "settings.json"),
    glassCommit: commit,
    now,
  })

  const thumbnail = image.resize({ width: 640 }).toJPEG(70).toString("base64")

  return { id, screenshot: `data:image/jpeg;base64,${thumbnail}` }
}

let glassWindow: Electron.BrowserWindow | undefined

let tray: Tray | undefined

const removeTray = () => {
  tray?.destroy()
  tray = undefined
}

const createWindow = () => {
  const initialOverlay = titleBarOverlay()

  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    title: windowTitle,
    titleBarStyle: "hidden",
    titleBarOverlay: initialOverlay,
    show: false,
    backgroundColor: initialOverlay.color,
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
      webviewTag: true,
      additionalArguments: [
        `--glass-outbox=${encodeURIComponent(dataDirectory)}`,
        ...(testCopy ? [TEST_COPY_ARGUMENT] : []),
      ],
    },
  })

  glassWindow = window

  if (ownIcon !== undefined && process.platform !== "darwin") window.setIcon(ownIcon)

  // WARNING: Without this, the page's own <title> replaces the window's.
  window.on("page-title-updated", (event) => event.preventDefault())

  const updateTheme = () => updateWindowTheme(window)

  const releaseWindow = () => {
    if (glassWindow === window) glassWindow = undefined
  }

  nativeTheme.on("updated", updateTheme)
  window.once("close", releaseWindow)
  window.once("closed", () => {
    releaseWindow()
    nativeTheme.off("updated", updateTheme)
  })

  window.removeMenu()
  window.webContents.on("context-menu", (_event, params) => {
    const { webContents } = window
    const { editFlags, isEditable, misspelledWord, selectionText } = params
    const items: MenuItemConstructorOptions[] = []

    if (isEditable) {
      if (misspelledWord) {
        for (const suggestion of params.dictionarySuggestions) {
          items.push({
            label: suggestion,
            click: () => webContents.replaceMisspelling(suggestion),
          })
        }

        if (params.dictionarySuggestions.length === 0)
          items.push({ label: "No spelling suggestions", enabled: false })

        items.push(
          {
            label: "Add to dictionary",
            click: () => {
              webContents.session.addWordToSpellCheckerDictionary(misspelledWord)
            },
          },
          { type: "separator" },
        )
      }

      items.push(
        { role: "cut", enabled: editFlags.canCut },
        { role: "copy", enabled: editFlags.canCopy },
        { role: "paste", enabled: editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", enabled: editFlags.canSelectAll },
      )
    } else if (selectionText) {
      items.push({ role: "copy", enabled: editFlags.canCopy })
    }

    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window })
  })
  window.once("ready-to-show", () => {
    window.show()
    removeTray()
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    openInBrowser(url)

    return { action: "deny" }
  })
  window.webContents.on("will-navigate", (event) => {
    if (event.url.startsWith(`${rendererOrigin}/`)) return

    event.preventDefault()
    openInBrowser(event.url)
  })
  void window.loadURL(devServerUrl ?? `${APP_ORIGIN}/index.html`)
}

const bringGlassToFront = () => {
  if (glassWindow === undefined || glassWindow.isDestroyed()) return createWindow()

  if (glassWindow.isMinimized()) glassWindow.restore()

  if (process.platform === "darwin") app.focus({ steal: true })
  glassWindow.show()
}

const createTray = () => {
  const created = new Tray(icon)
  created.setToolTip(windowTitle)
  created.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Glass", click: bringGlassToFront },
      { label: "Quit Glass", click: () => app.quit() },
    ]),
  )
  created.on("click", bringGlassToFront)

  return created
}

let backendEndpoint = Promise.withResolvers<BackendEndpoint>()

const backendUp = (endpoint: BackendEndpoint) => backendEndpoint.resolve(endpoint)

const backendDown = () => {
  backendEndpoint = Promise.withResolvers()
}

const backendFailed = Promise.withResolvers<BackendFailure>()

const reportFailure = (kind: BackendFailure["kind"], message: string) =>
  backendFailed.resolve({ kind, message, logFile })

if (runsInTray) {
  if (!app.requestSingleInstanceLock()) app.exit()

  app.on("second-instance", bringGlassToFront)
  app.once("before-quit", () => {
    removeTray()
    app.off("second-instance", bringGlassToFront)
    app.once("second-instance", () => app.relaunch())
  })
}

void app.whenReady().then(() => {
  ipcMain.handle(BACKEND_ENDPOINT_CHANNEL, () => backendEndpoint.promise)
  ipcMain.handle(BACKEND_FAILURE_CHANNEL, () => backendFailed.promise)
  ipcMain.handle(RESOURCE_USAGE_CHANNEL, () => readResourceUsage(app.getAppMetrics()))
  ipcMain.handle(SET_APPEARANCE_CHANNEL, (_event, next: Appearance) => {
    theme = next.theme
    nativeTheme.themeSource = next.colorScheme

    if (glassWindow !== undefined) updateWindowTheme(glassWindow)

    return nativeTheme.shouldUseDarkColors ? "dark" : "light"
  })
  ipcMain.handle(CHOOSE_FOLDER_CHANNEL, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = { properties: ["openDirectory" as const] }

    const chosen =
      window === null
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(window, options)

    return chosen.canceled ? null : (chosen.filePaths[0] ?? null)
  })
  ipcMain.handle(BRING_TO_FRONT_CHANNEL, bringGlassToFront)
  ipcMain.handle(OPEN_FILE_CHANNEL, (_event, file: string) => openFile(file))
  ipcMain.handle(SHOW_IN_FOLDER_CHANNEL, (_event, file: string) => shell.showItemInFolder(file))

  ipcMain.handle(RECORD_DOGFOOD_REPORT_CHANNEL, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)

    if (window === null) throw new Error("No window to record")

    return recordDogfoodReportOf(window)
  })
  ipcMain.handle(FINISH_DOGFOOD_REPORT_CHANNEL, (_event, details: DogfoodReportDetails) =>
    dogfoodReports.finish(details),
  )
  ipcMain.handle(DISCARD_DOGFOOD_REPORT_CHANNEL, (_event, id: string) => dogfoodReports.discard(id))

  ipcMain.handle(RELAUNCH_CHANNEL, () => {
    app.relaunch()
    app.quit()
  })

  if (devServerUrl === undefined) serveRenderer()

  if (ownIcon !== undefined) app.dock?.setIcon(ownIcon)

  setUpBrowserPanes({
    preload: join(__dirname, "../browserPreload/index.cjs"),
    threadFileUrl: async (place, file) => {
      const [{ threadFileUrl }, endpoint] = await Promise.all([
        import("./backend"),
        backendEndpoint.promise,
      ])

      return threadFileUrl(endpoint, place, file)
    },
    openTunnel: async (threadId, port) => {
      const [{ sandboxTunnelUrl }, { openSandboxTunnel }, endpoint] = await Promise.all([
        import("./backend"),
        import("./sandboxTunnel"),
        backendEndpoint.promise,
      ])

      return openSandboxTunnel(sandboxTunnelUrl(endpoint, threadId, port))
    },
  })
  keepVisualizationsOffThisDevice()
  protocol.handle(VISUALIZATION_SCHEME, async (request) => {
    const [{ visualizationUrl }, endpoint] = await Promise.all([
      import("./backend"),
      backendEndpoint.promise,
    ])

    const url = visualizationUrl(endpoint, new URL(request.url).hostname)

    if (url === null) return new Response("No such Visualization.", { status: 404 })

    try {
      return await fetch(url)
    } catch {
      return new Response("Glass's backend isn't answering", { status: 503 })
    }
  })
  createWindow()
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  import("./backend")
    .then(({ runBackend }) =>
      runBackend({
        entry: resources.server,
        rendererOrigin,
        logFile,
        dataDirectory,
        onReady: backendUp,
        onDown: backendDown,
        onFailure: reportFailure,
      }),
    )
    .catch((error) => {
      console.error(error)
      reportFailure("start", "Couldn't load the backend")
    })
})

app.on("window-all-closed", () => {
  if (runsInTray) tray ??= createTray()
  else if (process.platform !== "darwin") app.quit()
})
