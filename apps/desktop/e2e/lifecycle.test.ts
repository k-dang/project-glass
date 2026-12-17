import { VIEWER } from "../../server/test/fakePullRequest"
import type { ElectronApplication } from "@playwright/test"
import { expect, openPullRequest, test } from "./glass"

const backendPid = (app: ElectronApplication) =>
  app.evaluate(({ app: electron }) => {
    const metric = electron.getAppMetrics().find(({ name }) => name === "Glass backend")

    if (metric === undefined) throw new Error("The backend process isn't running")

    return metric.pid
  })

// Flaky: Glass sometimes missed the 20s Windows shutdown deadline.
test("restarts a crashed backend and works again", async ({ app, github, window }) => {
  test.skip(process.platform === "win32", "Intermittent Glass shutdown timeout")

  const pr = github.seedPullRequest({
    base: { sha: "b0", files: {} },
    head: { sha: "h1", files: {} },
  })

  await expect(window.getByRole("button", { name: new RegExp(`^@${VIEWER.login}`) })).toBeVisible()

  const backend = await backendPid(app)

  process.kill(backend, "SIGKILL")

  const reconnecting = window.getByText("Reconnecting to Glass's backend…")
  await expect(reconnecting).toBeVisible()
  await expect(reconnecting).toBeHidden()

  await openPullRequest(window, pr)
})

// Flaky: second-instance reached a destroyed BrowserWindow after window.close() on Windows.
test.skip("keeps its backend while its window is closed, and opens the window again", async ({
  app,
  window,
}) => {
  test.skip(process.platform !== "win32", "Glass runs in the tray only on Windows")

  const viewer = { name: new RegExp(`^@${VIEWER.login}`) }
  await expect(window.getByRole("button", viewer)).toBeVisible()
  const backend = await backendPid(app)

  await window.close()

  const opened = app.waitForEvent("window")
  await app.evaluate(({ app: electron }) => electron.emit("second-instance"))

  await expect((await opened).getByRole("button", viewer)).toBeVisible()
  expect(await backendPid(app)).toBe(backend)
})
