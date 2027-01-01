import { VISUALIZATION_SCHEME } from "@glass/contracts/desktop"
import { createSocket } from "node:dgram"
import { once } from "node:events"
import { createServer } from "node:net"
import { PAGE_POLICY_HEADERS } from "../../server/src/visualizationPage"
import { dashboardPainted } from "../../server/test/demoHome"
import { portOf } from "../../server/test/ports"
import type { ElectronApplication } from "@playwright/test"
import { expect, openPullRequest, test } from "./glass"

const loadedFromBackend = "Your Queue is empty."

const serveVisualization = (app: ElectronApplication, html: string) =>
  app.evaluate(
    ({ protocol }, { scheme, body, policy }) => {
      protocol.unhandle(scheme)
      protocol.handle(
        scheme,
        () => new Response(body, { headers: { "content-type": "text/html", ...policy } }),
      )
    },
    { scheme: VISUALIZATION_SCHEME, body: html, policy: PAGE_POLICY_HEADERS },
  )

const backendPid = (app: ElectronApplication) =>
  app.evaluate(({ app: electron }) => {
    const metric = electron.getAppMetrics().find(({ name }) => name === "Glass backend")

    if (metric === undefined) throw new Error("The backend process isn't running")

    return metric.pid
  })

test("restarts a crashed backend and works again", async ({ app, github, window }) => {
  const pr = github.seedPullRequest({
    base: { sha: "b0", files: {} },
    head: { sha: "h1", files: {} },
  })

  await expect(window.getByText(loadedFromBackend)).toBeVisible()

  const backend = await backendPid(app)

  process.kill(backend, "SIGKILL")

  const reconnecting = window.getByText("Reconnecting to Glass's backend…")
  await expect(reconnecting).toBeVisible()
  await window.evaluate(dashboardPainted(undefined))
  expect(await reconnecting.isVisible()).toBe(false)

  await openPullRequest(window, pr)
})

test("keeps its backend while its window is closed, and opens the window again", async ({
  app,
  window,
}) => {
  test.skip(process.platform !== "win32", "Glass runs in the tray only on Windows")

  await expect(window.getByText(loadedFromBackend)).toBeVisible()
  const backend = await backendPid(app)

  for (const launchDuring of ["close", "closed"]) {
    const opened = app.waitForEvent("window")
    await app.evaluate(({ app: electron, BrowserWindow }, at) => {
      const [closing] = BrowserWindow.getAllWindows()

      if (closing === undefined) throw new Error("No Glass window to close")
      const launch = () => electron.emit("second-instance")

      if (at === "close") closing.once("close", launch)
      else closing.prependOnceListener("closed", launch)

      closing.close()
    }, launchDuring)
    await expect((await opened).getByText(loadedFromBackend)).toBeVisible()
  }

  const windows = await app.evaluate(({ app: electron, BrowserWindow }) => {
    electron.emit("second-instance")

    return BrowserWindow.getAllWindows().length
  })

  expect(windows).toBe(1)
  expect(await backendPid(app)).toBe(backend)
})

// Flaky: The Hide Threads panel tooltip never appeared after 20s on Linux CI, then the same shard passed on main and locally.
test("keeps a title strip tooltip from turning the window into a drag area", async ({ window }) => {
  test.skip(process.platform === "linux", "Flaky on Linux CI")

  await window.getByRole("link", { name: "Threads" }).click()
  await window.getByRole("button", { name: "Hide Threads panel" }).hover()

  const tooltip = window.getByRole("tooltip", { name: "Hide Threads panel" })
  await expect(tooltip).toBeVisible()
  await expect(tooltip).toHaveCSS("app-region", "none")
})

test("keeps a frame nested in a Visualization off this device", async ({ app, window }) => {
  let connections = 0

  const server = createServer((socket) => {
    connections++
    socket.destroy()
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))

  try {
    const image = `<img src='https://127.0.0.1:${portOf(server)}/' onerror='top.postMessage(&quot;image failed&quot;, &quot;*&quot;)'>`

    await serveVisualization(app, `<!doctype html><iframe srcdoc="${image}"></iframe>`)

    await window.evaluate(`new Promise((resolve) => {
      window.addEventListener("message", ({ data }) => {
        if (data === "image failed") resolve()
      })

      const frame = document.createElement("iframe")
      frame.setAttribute("sandbox", "allow-scripts")
      frame.src = "${VISUALIZATION_SCHEME}://nested-frame/"
      document.body.append(frame)
    })`)

    expect(connections).toBe(0)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

// Flaky: WebRTC in the about:blank frame was still "gathering" after 20s on Linux CI, with no connection attempts.
test("keeps a Visualization's WebRTC off the network", async ({ app, window }) => {
  test.skip(process.platform === "linux", "Flaky on Linux CI")

  let attempts = 0

  const tcp = createServer((socket) => {
    attempts++
    socket.destroy()
  })

  const udp = createSocket("udp4", () => attempts++)

  await Promise.all([
    once(tcp.listen(0, "127.0.0.1"), "listening"),
    once(udp.bind(0, "127.0.0.1"), "listening"),
  ])

  const connect = `onmessage = () => {
    const connection = new RTCPeerConnection({
      iceServers: [
        { urls: 'turn:127.0.0.1:${portOf(tcp)}?transport=tcp', username: 'u', credential: 'p' },
        { urls: 'stun:127.0.0.1:${udp.address().port}' },
      ],
    });
    connection.onicegatheringstatechange = () => {
      if (connection.iceGatheringState === 'complete') top.postMessage('gathered', '*');
    };
    connection.createDataChannel('data');
    connection.setLocalDescription();
  };
  top.postMessage('ready', '*');`

  const pages = {
    page: `<script>${connect}</script>`,
    srcdoc: `<iframe srcdoc="<script>${connect}</script>"></iframe>`,
    "about:blank": `<iframe src="javascript:${encodeURIComponent(connect)}"></iframe>`,
  }

  const processEnded = async () => {
    try {
      return await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(({ webContents }) =>
          webContents.mainFrame.frames.some(({ osProcessId }) => osProcessId === 0),
        ),
      )
    } catch (error) {
      if (String(error).includes("Render frame was disposed")) return false

      throw error
    }
  }

  try {
    await window.evaluate(`window.addEventListener("message", ({ data, source }) => {
      window.heard = data
      if (data === "ready") source.postMessage("connect", "*")
    })`)

    for (const [name, html] of Object.entries(pages)) {
      await serveVisualization(app, `<!doctype html>${html}`)
      await window.evaluate(`{
        window.heard = null
        document.querySelector("iframe")?.remove()

        const frame = document.createElement("iframe")
        frame.setAttribute("sandbox", "allow-scripts")
        frame.src = "${VISUALIZATION_SCHEME}://webrtc/"
        document.body.append(frame)
      }`)

      await expect
        .poll(
          async () => {
            const heard = await window.evaluate<string | null>("window.heard")

            if (attempts > 0) return "reached this device"

            if (heard === null) return "not started"

            return heard === "gathered" || (await processEnded()) ? "blocked" : "gathering"
          },
          { message: `WebRTC in ${name}` },
        )
        .toBe("blocked")
    }

    expect(attempts).toBe(0)
  } finally {
    await Promise.all([
      new Promise((resolve) => tcp.close(resolve)),
      new Promise<void>((resolve) => udp.close(resolve)),
    ])
  }
})
