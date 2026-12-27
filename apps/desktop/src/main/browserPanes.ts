import type { PlaceTag } from "@glass/contracts"
import {
  BROWSER_PARTITION,
  FORGET_SANDBOX_BROWSER_CHANNEL,
  SANDBOX_STOPPED_CHANNEL,
  sandboxBrowserPartition,
  sandboxThreadOf,
  THREAD_FILE_SCHEME,
} from "@glass/contracts/desktop"
import { app, ipcMain, type Session, session, type WebContents, webContents } from "electron"
import { isIP } from "node:net"
import { sandboxPartitions } from "./sandboxPartitions"
import { type OpenTunnel, publicAddressCheck, startSandboxProxy } from "./sandboxProxy"

const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  "fullscreen",
])

const PAGE_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", `${THREAD_FILE_SCHEME}:`])

interface SandboxBrowser {
  readonly browser: Session
  readonly proxy: ReturnType<typeof startSandboxProxy>
  stopped: boolean
}

const POPUP = { width: 520, height: 680, autoHideMenuBar: true }

const opensInPane = (address: string) => {
  const url = URL.parse(address)

  return url !== null && (PAGE_PROTOCOLS.has(url.protocol) || url.href === "about:blank")
}

const reachesPrivateNetwork = async (resolver: Session, page: string) => {
  const url = URL.parse(page)

  if (url === null || url.hostname === "") return true

  const host = url.hostname.replace(/^\[(.*)\]$/, "$1")

  const isPublic = publicAddressCheck()

  if (isIP(host) !== 0) return !isPublic(host)

  try {
    const { endpoints } = await resolver.resolveHost(host)

    return !endpoints.every((endpoint) => isPublic(endpoint.address))
  } catch {
    return true
  }
}

export const keepVisualizationsOffThisDevice = () => {
  const glass = session.defaultSession

  glass.webRequest.onBeforeRequest({ urls: ["https://*/*"] }, (details, callback) => {
    // WARNING: Only Glass's page is a top frame. Don't match URLs: a Visualization can nest about:srcdoc.
    if (details.frame?.parent === null) return callback({})

    void reachesPrivateNetwork(glass, details.url).then((cancel) => callback({ cancel }))
  })
}

export const threadFileOf = (request: Request) => {
  const url = URL.parse(request.url)

  if (
    url === null ||
    ("initiatorOrigin" in request && request.initiatorOrigin !== `${url.protocol}//${url.host}`)
  )
    return null

  try {
    return {
      threadId: url.hostname,
      path: url.pathname.slice(1).split("/").map(decodeURIComponent),
    }
  } catch {
    return null
  }
}

const keepToPage = (event: { readonly url: string; preventDefault: () => void }) => {
  if (!opensInPane(event.url)) event.preventDefault()
}

const keepToPages = (contents: WebContents) => {
  contents.setWindowOpenHandler(({ url }) =>
    opensInPane(url)
      ? { action: "allow", overrideBrowserWindowOptions: POPUP }
      : { action: "deny" },
  )
  contents.on("will-navigate", keepToPage)
  contents.on("will-redirect", keepToPage)
}

const panePreferences = (preload: string) => ({
  preload,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  disablePopups: false,
  transparent: false,
})

export const setUpBrowserPanes = (options: {
  readonly preload: string
  readonly threadFileUrl: (
    place: PlaceTag,
    file: NonNullable<ReturnType<typeof threadFileOf>>,
  ) => Promise<string | null>
  readonly openTunnel: OpenTunnel
}) => {
  const setUp = (browser: Session, place: PlaceTag) => {
    browser.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(ALLOWED_PERMISSIONS.has(permission)),
    )
    browser.setPermissionCheckHandler((_contents, permission) =>
      ALLOWED_PERMISSIONS.has(permission),
    )
    browser.protocol.handle(THREAD_FILE_SCHEME, async (request) => {
      const file = threadFileOf(request)

      try {
        const url = file === null ? null : await options.threadFileUrl(place, file)

        return url === null ? new Response("No such file.", { status: 404 }) : await fetch(url)
      } catch {
        return new Response("Glass's backend isn't answering", { status: 503 })
      }
    })
  }

  const local = session.fromPartition(BROWSER_PARTITION)
  const sandboxes = new Map<string, SandboxBrowser>()
  const sandboxSessions = new WeakSet<Session>()
  const isPaneSession = (browser: Session) => browser === local || sandboxSessions.has(browser)
  const proxyLogins = new Map<number, { readonly username: string; readonly password: string }>()

  app.on("login", (event, _contents, _details, asked, answer) => {
    const login = asked.isProxy && asked.host === "127.0.0.1" ? proxyLogins.get(asked.port) : null

    if (login === null || login === undefined) return

    event.preventDefault()
    answer(login.username, login.password)
  })

  setUp(local, "local")

  const openTunnel: OpenTunnel = async (threadId, port) => {
    const opened = await options.openTunnel(threadId, port)
    const sandbox = sandboxes.get(threadId)

    if (sandbox !== undefined) sandbox.stopped = opened === "stopped"

    return opened
  }

  const setUpSandboxBrowser = (threadId: string) => {
    if (sandboxes.has(threadId)) return

    const browser = session.fromPartition(sandboxBrowserPartition(threadId))

    const proxy = startSandboxProxy(threadId, { reachable: publicAddressCheck, openTunnel })

    const proxied = proxy.then(({ port, username, password }) => {
      proxyLogins.set(port, { username, password })

      return browser.setProxy({
        proxyRules: `http://127.0.0.1:${port}`,
        proxyBypassRules: "<-loopback>",
      })
    })

    proxied.catch((cause: unknown) =>
      console.error("A Sandbox Browser pane can't load pages: its proxy didn't start", cause),
    )

    setUp(browser, "sandbox")
    browser.webRequest.onBeforeRequest(
      (_details, callback) =>
        void proxied.then(
          () => callback({}),
          () => callback({ cancel: true }),
        ),
    )
    sandboxes.set(threadId, { browser, proxy, stopped: false })
    sandboxSessions.add(browser)
  }

  ipcMain.handle(
    SANDBOX_STOPPED_CHANNEL,
    (_event, threadId: string) => sandboxes.get(threadId)?.stopped === true,
  )

  const closeSandbox = async ({ browser, proxy }: SandboxBrowser) => {
    for (const page of webContents.getAllWebContents())
      if (!page.isDestroyed() && page.session === browser) page.close()

    const results = await Promise.allSettled([
      proxy.then(
        ({ port, password, close }) => {
          if (proxyLogins.get(port)?.password !== password) return undefined
          proxyLogins.delete(port)

          return close()
        },
        () => undefined,
      ),
      browser.clearData(),
      browser.clearAuthCache(),
    ])

    for (const result of results) if (result.status === "rejected") throw result.reason
  }

  const partitions = sandboxPartitions(app.getPath("sessionData"), sandboxes, closeSandbox)

  void partitions
    .removeShared()
    .catch((cause: unknown) => console.error("Couldn't delete old Sandbox browser sign-ins", cause))
  ipcMain.handle(FORGET_SANDBOX_BROWSER_CHANNEL, (_event, threadId: string) =>
    partitions.forget(threadId),
  )

  app.on("web-contents-created", (_event, contents) => {
    const inSandbox = sandboxSessions.has(contents.session)

    if (isPaneSession(contents.session)) keepToPages(contents)

    if (inSandbox) contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")

    contents.on("will-attach-webview", (event, webPreferences, params) => {
      const partition = params.partition ?? ""
      const sandboxThread = sandboxThreadOf(partition)

      if (
        contents.session !== session.defaultSession ||
        (partition !== BROWSER_PARTITION && sandboxThread === null) ||
        (sandboxThread !== null && partitions.retired(sandboxThread)) ||
        params.src !== "about:blank"
      ) {
        event.preventDefault()

        return
      }

      if (sandboxThread !== null) setUpSandboxBrowser(sandboxThread)

      Object.assign(webPreferences, panePreferences(options.preload))
    })
  })
}
