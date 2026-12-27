import { VISUALIZATION_SCHEME } from "@glass/contracts/desktop"
import { createServer } from "node:net"
import { PAGE_CONTENT_SECURITY_POLICY } from "../../server/src/visualizationPage"
import { dashboardPainted } from "../../server/test/demoHome"
import { VIEWER } from "../../server/test/fakePullRequest"
import { portOf } from "../../server/test/ports"
import type { ElectronApplication } from "@playwright/test"
import { expect, openPullRequest, test } from "./glass"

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

  await expect(window.getByRole("button", { name: new RegExp(`^@${VIEWER.login}`) })).toBeVisible()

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

  const viewer = { name: new RegExp(`^@${VIEWER.login}`) }
  await expect(window.getByRole("button", viewer)).toBeVisible()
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
    await expect((await opened).getByRole("button", viewer)).toBeVisible()
  }

  const windows = await app.evaluate(({ app: electron, BrowserWindow }) => {
    electron.emit("second-instance")

    return BrowserWindow.getAllWindows().length
  })

  expect(windows).toBe(1)
  expect(await backendPid(app)).toBe(backend)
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

    await app.evaluate(
      ({ protocol }, { scheme, html, policy }) => {
        protocol.unhandle(scheme)
        protocol.handle(
          scheme,
          () =>
            new Response(html, {
              headers: { "content-type": "text/html", "content-security-policy": policy },
            }),
        )
      },
      {
        scheme: VISUALIZATION_SCHEME,
        html: `<!doctype html><iframe srcdoc="${image}"></iframe>`,
        policy: PAGE_CONTENT_SECURITY_POLICY,
      },
    )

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
